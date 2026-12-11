# Albarque repository instructions

## Threat Model Maintenance

When implementing or reviewing changes that affect security, read
[the threat model](docs/threat-model.md). Check for new threats, attack surfaces,
trust boundaries, and sensitive data flows.

- Update the threat model in the same PR when security-relevant architecture,
  functionality, or assumptions change. Leave it untouched for unrelated changes.
- Document new threats, implemented mitigations, and residual risks. Verify
  mitigations against the code and label planned controls as planned.
- Preserve existing security requirements. Explicitly justify any removal.
- Keep credentials, secrets, and private user data out of the threat model.
