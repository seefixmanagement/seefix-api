# Automation image detector integration

The server adapter is provider-neutral. It does not itself determine whether an image is AI-generated and does not ship a trained detector. Keep `IMAGE_AUTHENTICITY_ENABLED=off` until an approved provider and deployment validation are available. Existing evidence without a server PASS must not be treated as verified for future autonomous routing or completion.

## Configuration

- `IMAGE_AUTHENTICITY_ENABLED=enforce` enables fail-closed checks on report and completion submissions.
- `IMAGE_DETECTOR_URL`: approved HTTPS endpoint; `IMAGE_DETECTOR_KEY`: private bearer credential; `IMAGE_DETECTOR_VERSION`: expected provider version. Consult `.env.example` for timeout settings. Never commit live credentials.
- Review provider privacy, image retention, training usage, data transfer, access controls, and accuracy before sending campus evidence.

## Contract

POST the original image bytes (JPEG, PNG or WebP), with its content type, `Authorization: Bearer <key>`, `X-Image-SHA256` (lowercase hex SHA-256), and `X-Detector-Version`. The provider must compute its verdict on those bytes, not accept a client claim. Return JSON containing `sha256`, `version`, `status` (`PASS`, `SUSPECTED_SYNTHETIC`, or `INCONCLUSIVE`), and optional `score` (number 0–1 or null). A score is not proof of authenticity. Invalid response, mismatch, timeout or outage never produces PASS.

The API fetches only the configured Cloudinary account's versioned original, computes SHA-256 itself, checks the expected provider response, and binds a one-time PASS to the exact user, purpose, asset and version in the submission transaction. Both legacy multipart and direct upload flows are checked. Do not enable overwriting evidence assets. Rejected or unavailable submissions retain the reporter's local draft or completion input; replace or retry as indicated. No automated override is implied.

## Release gate

Run the mock HTTP and disposable PostgreSQL regression, then validate the real provider on representative genuine, edited and generated campus evidence. Verify Cloudinary original/version behavior, provider latency across a full photo batch, Vercel time limits, outage behavior, privacy approval and false positives/negatives. No model accuracy or production readiness is established by mock tests. Configure and enable during the consolidated owner cutover only.

Server screening now uses at most three concurrent images per wave and a 40-second network screening budget, below the configured 60-second API execution limit (other request/DB work also consumes time). Declared byte digest mismatch is rejected before provider transfer. Later waves do not start after rejection; no automatic provider retry. Provider quotas and actual end-to-end latency still require approved real-provider acceptance.
