# Release public keys

Put the Ed25519 **public** key(s) that sign Enderite releases here (`*.pub`, PEM). `scripts/install.sh` copies them to
`/etc/enderite/release-keys/` (root-owned); the updater and every self-updating daemon trust only the keys in that directory.

`enderite-release.pub` is the project's release key. The owner of the project keeps the private half offline and commits only
the `.pub` (a new one can be made with `scripts/release.sh keygen`). Until a key is installed, in-panel updates are refused (not silently accepted).
Key rotation: install the new `.pub` next to the old one, sign the next release with the new key, remove the old key later.
