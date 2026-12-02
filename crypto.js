// End-to-end encryption using the browser's built-in Web Crypto.
// ECDH P-256 key agreement, HKDF, AES-256-GCM; private key locked with PBKDF2 from the passphrase.
window.KyoCrypto = (() => {
  const S = crypto.subtle, enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const raw = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const random = n => crypto.getRandomValues(new Uint8Array(n));
  const EC = { name: "ECDH", namedCurve: "P-256" };
  const importPrivate = bytes => S.importKey("pkcs8", bytes, EC, false, ["deriveBits"]);

  async function passKey(passphrase, salt) {
    const base = await S.importKey("raw", enc.encode(passphrase.normalize()), "PBKDF2", false, ["deriveKey"]);
    return S.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  async function lockBytes(secret, bytes) {
    const salt = random(16), iv = random(12);
    const wrapped = await S.encrypt({ name: "AES-GCM", iv }, await passKey(secret, salt), bytes);
    return [b64(salt), b64(iv), b64(wrapped)];
  }
  async function openBytes(secret, salt, iv, wrapped) {
    return S.decrypt({ name: "AES-GCM", iv: raw(iv) }, await passKey(secret, raw(salt)), raw(wrapped));
  }

  // 32 characters from a 32-letter alphabet = 160 random bits
  const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const newCode = () => Array.from(random(32), n => ALPHABET[n % 32]).join("").match(/.{4}/g).join("-");
  const clean = code => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

  // Locks the private key twice: once with the passphrase, once with a new recovery key
  async function protect(passphrase, bytes) {
    const recovery = newCode();
    const [salt, iv, wrapped_key] = await lockBytes(passphrase, bytes);
    const [rec_salt, rec_iv, rec_wrapped_key] = await lockBytes(clean(recovery), bytes);
    return { priv: await importPrivate(bytes), recovery, backup: { salt, iv, wrapped_key, rec_salt, rec_iv, rec_wrapped_key } };
  }

  async function create(passphrase) {
    const pair = await S.generateKey(EC, true, ["deriveBits"]);
    const made = await protect(passphrase, await S.exportKey("pkcs8", pair.privateKey));
    return { ...made, pub: b64(await S.exportKey("raw", pair.publicKey)) };
  }

  async function unlock(passphrase, k) {
    return importPrivate(await openBytes(passphrase, k.salt, k.iv, k.wrapped_key));
  }

  async function recover(code, k, newPassphrase) {
    return protect(newPassphrase, await openBytes(clean(code), k.rec_salt, k.rec_iv, k.rec_wrapped_key));
  }

  async function chatKey(priv, peerPub, idA, idB) {
    const pub = await S.importKey("raw", raw(peerPub), EC, false, []);
    const bits = await S.deriveBits({ name: "ECDH", public: pub }, priv, 256);
    const base = await S.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
    return S.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("kyo-v1:" + [idA, idB].sort().join(":")) },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  // The direction is authenticated, so a message can't be flipped to look like the other person sent it
  const params = (iv, from, to) => ({ name: "AES-GCM", iv, additionalData: enc.encode(from + ">" + to) });

  async function seal(key, text, from, to) {
    const iv = random(12);
    return { iv: b64(iv), ciphertext: b64(await S.encrypt(params(iv, from, to), key, enc.encode(text))) };
  }
  async function open(key, m, from, to) {
    return dec.decode(await S.decrypt(params(raw(m.iv), from, to), key, raw(m.ciphertext)));
  }

  async function safetyNumber(a, b) {
    const hash = new Uint8Array(await S.digest("SHA-256", enc.encode([a, b].sort().join("|"))));
    return Array.from({ length: 8 }, (_, i) =>
      String(new DataView(hash.buffer).getUint32(i * 4) % 100000).padStart(5, "0")).join(" ");
  }

  // This device's copy of the private key (non-extractable)
  async function store(mode, fn) {
    const idb = await new Promise((ok, no) => {
      const r = indexedDB.open("kyo", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("keys");
      r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
    });
    return new Promise((ok, no) => {
      const t = idb.transaction("keys", mode), r = fn(t.objectStore("keys"));
      t.oncomplete = () => { idb.close(); ok(r.result); };
      t.onerror = () => no(t.error);
    });
  }

  return {
    create, unlock, recover, chatKey, seal, open, safetyNumber,
    load: id => store("readonly", s => s.get(id)),
    save: (id, v) => store("readwrite", s => s.put(v, id)),
    forget: id => store("readwrite", s => s.delete(id))
  };
})();
