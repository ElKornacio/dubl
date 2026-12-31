# Security and privacy

The current release is the supported line. Upgrade the whole static bundle together and verify the displayed version. Review the origin and hosting account carefully. An operator who can replace the JavaScript can change what a microphone permission does.

## Reporting

Use **Security → Report a vulnerability** on the upstream repository when available. If private reporting is unavailable, ask a maintainer for a private contact in a public issue without sharing details. Send the affected version, impact and a minimal synthetic reproducer privately. Do not send a personal recording, pairing code or live diagnostic URL. For a compromised deployment, disable the receiver, rotate the code and review access to stored data.

## Boundaries

- Default operation processes files and microphone input on the device. A host can still see ordinary page and asset requests. Anyone with access to that browser profile or scripts on the same origin could access the saved media. Use a dedicated origin.
- Never serve the whole checkout or the diagnostic data directory. Deploy a clean web ZIP. Use HTTPS away from loopback. Keep operating systems, decoders and browsers up to date.
- Diagnostics are optional. Treat the pairing code like a password. A holder can submit untrusted data. The HTTP API accepts reports and returns pending requests to the tab. It has no endpoint for reading stored sessions or downloading clips. Use one instance per trust boundary. Limit request rates, data retention, disk usage and network access outside the process.
- A local operator with data directory access can read test records and queue requests. Audio requires the server flag and a paired tab with audio enabled. That permission covers successive individual requests until revoked. The buffer may pick up nearby conversations. Obtain consent and stop collection after each experiment.
- The receiver stores files without application-level encryption. Use a private directory, encrypted storage and limited accounts. Do not share private clips with external tools. Treat incoming files and log strings as untrusted, including when using agents. See [retention and cleanup](docs/diagnostics.md#5-end-the-test).
