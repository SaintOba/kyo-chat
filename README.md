# Kyo Chat

## Setup
Use a fresh Supabase project. The encrypted `schema.sql` does not upgrade the first version.

1. Create a project at supabase.com.
2. SQL Editor: paste all of `schema.sql` and run it. Then paste all of `schema-media.sql` and run that too.
3. Project Settings > API: copy the Project URL and anon/publishable key into `config.js`. Never use the service_role/secret key.
4. Netlify: drag the `kyo-chat` folder into Netlify Drop (app.netlify.com/drop).
5. Supabase > Authentication > URL Configuration: set Site URL to your Netlify link.

For quick testing you can turn off "Confirm email" under Authentication settings. Turn it back on before real users join.

## Encryption
Messages are encrypted in the browser (ECDH P-256, HKDF, AES-256-GCM). The private key is stored in the database only after being locked with the user's passphrase (PBKDF2, 600,000 rounds). Contacts can compare safety numbers with the Verify button. At setup each user gets a recovery key. "Forgot passphrase?" uses it to set a new passphrase and issues a new recovery key. Logging out removes the key from that device.

## Photos, voice notes and status
Chat photos, voice notes and status content are encrypted in the browser before upload. Profile pictures are NOT end-to-end encrypted. File sizes, timing and who shared a status with whom are visible to the project owner. Status goes to people you have sent a message to, and hides after 24 hours; its files are deleted when the owner next opens Status. Voice notes are limited to 2 minutes.

## Profiles, notifications and appearance
Run `schema-profile.sql` once for display names and "about" (not end-to-end encrypted). For notifications when the app is closed, run `schema-push.sql` and deploy the `send-push` Edge Function. Appearance choices are saved per device. Icons are from Lucide (see LUCIDE-LICENSE).

## Install as an app (PWA)
Android/Chrome: Settings tab > Install Kyo Chat, or browser menu > Install app. iPhone: Safari > Share > Add to Home Screen. It needs internet to chat, and closed-app notifications need the push setup.

## Status views and replies
Run `schema-status-views.sql` once. The owner of a status can see who viewed it and when; this is not end-to-end encrypted, and the project owner can see it too. Replies are normal encrypted messages that include a short copy of the status text.

## Calls
One-to-one voice and video calls (`calls.js`). The person called needs the app open; if it's closed they get the normal message alert and can open it while it's still ringing. Calls connect directly, so each side can learn the other's IP address. Some networks need a TURN server (see the top of `calls.js`).

## Deleting messages
Run `schema-delete.sql` once. "Delete for everyone" is sender-only and wipes the stored content; it can't remove copies someone already saved, screenshots, or alerts already shown.

## Videos and files
Run `schema-files.sql` once. Files up to 25 MB are encrypted on the device before upload. Supabase's free plan has limited storage and download allowance, so large videos use it up quickly.

## Test
Open the site in two browsers, make two accounts, search one username from the other and chat.

## Limits of version 1
- One-to-one chats; the latest 100 messages per chat
- Who messaged whom, when, read status and usernames are not encrypted
- No forward secrecy: if someone gets a user's private key (or passphrase plus database access), they can read that user's past messages
- If both the passphrase and recovery key are lost, old messages cannot be recovered
- Anyone with a user's recovery key and access to their account can read their chats
- Whoever controls the website files (you, Netlify, or an attacker who gets in) could ship code that reads messages
- A weak passphrase can be guessed by someone who copies the database
- This code has not had an independent security audit
- Online status uses a shared channel; anyone with the public key could see which user IDs are online

Groups: run `schema-groups.sql` once (after the other schema files). Group chats hold up to 20 people and every message is encrypted separately for each member. Group calls (voice, video, screen share) hold up to 6 people and use a meeting-style layout. For alerts when the app is closed, redeploy `send-push` and add a second webhook on `group_messages`.
