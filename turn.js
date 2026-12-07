// Relay (TURN) servers help calls connect on mobile data and across countries.
// Paste the details from your TURN provider below. Leave the list empty to use direct connections only.
// Example (Metered.ca gives you these values in its dashboard):
//   { urls: "turn:global.relay.metered.ca:80", username: "YOUR-USERNAME", credential: "YOUR-PASSWORD" },
//   { urls: "turn:global.relay.metered.ca:443", username: "YOUR-USERNAME", credential: "YOUR-PASSWORD" },
//   { urls: "turns:global.relay.metered.ca:443?transport=tcp", username: "YOUR-USERNAME", credential: "YOUR-PASSWORD" },
window.KYO_TURN = [
    {
        urls: "turn:global.relay.metered.ca:80",
        username: "743d21271472fe0954bb97d1",
        credential: "o7dQ7bkXN9vOp6jb",
      },
    {
        urls: "turn:global.relay.metered.ca:443",
        username: "743d21271472fe0954bb97d1",
        credential: "o7dQ7bkXN9vOp6jb",
    },
    {
        urls: "turns:global.relay.metered.ca:443?transport=tcp",
        username: "743d21271472fe0954bb97d1",
        credential: "o7dQ7bkXN9vOp6jb",
      },
];
