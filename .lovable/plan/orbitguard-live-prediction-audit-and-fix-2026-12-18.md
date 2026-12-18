# OrbitGuard Live Prediction audit and fix

## Confirmed by this audit

- The existing planner sends observatory latitude, longitude and elevation, target RA/Dec, FOV radius, data source, duration and Julian Date through server functions to `GET https://satchecker.cps.iau.org/fov/satellite-passes/`. It requests satellite grouping, illuminated satellites, orbital data and asynchronous processing.
- Local session times are converted to UTC and then Julian Date. Long sessions are split into 30-minute requests, with four concurrent workers, status polling every four seconds and an eight-minute per-task timeout.
- A real SatChecker 1.9.0 request was submitted and polled during this audit using Hanle coordinates, Andromeda at RA 10.6847° / Dec 41.2688°, a 2° FOV radius, 9 December 2026 13:00 UTC (JD 2461384.04166667), and a 900-second duration. It moved from PENDING to SUCCESS in about 50 seconds and returned 21 satellite groups containing 254 position samples. Applying OrbitGuard’s requested-radius filter retained 196 valid samples across 19 satellites, with CelesTrak and Space-Track sources and real orbital-element epochs.
- This confirms the provider endpoint and request shape. It does not yet confirm the complete planner-to-results browser journey after the fixes.
- Live and Demo modes already have separate code paths. A live failure shows an error and offers a Demo Mode switch; it does not call the synthetic generator. Loading, cancellation and retrieval time are already displayed.
- The satellite table already shows element epochs, but it does not show each result’s actual orbital source. The dashboard currently shows the requested source preference, which can be “any”, rather than the provider SatChecker actually used.
- The demo label currently says “DEMO”, not the requested explicit “DEMO DATA”.
- Malformed individual satellite or position records can currently be skipped, potentially turning an invalid non-empty response into a successful empty result. There are no focused tests for the SatChecker response parser or asynchronous submission/polling flow.

## Changes

1. **Harden the existing server-side SatChecker integration**
   - Preserve the existing endpoint, server-function boundary, request fields, coordinate handling, time conversion, request windows and concurrency.
   - Validate the asynchronous response structure and required position fields before grouping passes.
   - Distinguish a valid empty prediction from malformed data: an empty successful result may produce zero events, while an invalid or unreadable non-empty response must produce a helpful error.
   - Improve errors for rejected submissions, non-success HTTP responses, unknown or failed task states, network failures, request timeouts and polling timeouts.
   - Keep the public SatChecker URL and all provider access in server code. No API credential is required by the tested endpoint, and no secret will be added to frontend code.

2. **Make asynchronous progress and failure behaviour explicit**
   - Preserve submission, polling, completion, cancellation and request-window merging.
   - Show clear stages such as submitting, waiting for SatChecker, receiving results and building schedules, while retaining the existing progress indicator and cancel control.
   - Stop the run on failure or timeout, retain the existing planner and schedules, and never substitute generated demo passes for a failed live request.
   - Keep the existing switch to Demo Mode available after an error and require a deliberate plan generation in Demo Mode.

3. **Correct result provenance and demo labelling**
   - Display the actual orbital data source returned for each satellite whenever available, alongside NORAD ID, epoch and position details.
   - Summarize actual returned providers on the dashboard instead of presenting the requested “any” preference as the retrieved provider; keep the existing retrieval time.
   - Change synthetic-result badges to “DEMO DATA” and keep the existing explanatory demo banner and synthetic source description.
   - Preserve all routes, planner fields, scheduling logic, exports, navigation and visual design.

## Technical details

- Update the existing SatChecker server parser and typed result handling in `src/lib/satchecker.server.ts` and, only where needed, `src/lib/orbitguard/types.ts`.
- Keep browser calls in `src/lib/orbitguard/predict.ts` and the existing server functions in `src/lib/satchecker.functions.ts`; do not expose provider responses or credentials through a new public API route.
- Make focused presentation changes in the existing planner, results, dashboard and shared demo badge.
- Add unit tests with representative SatChecker-shaped data for valid results, valid zero-event results, malformed data, submission failure, pending-to-success polling, task failure and timeout behaviour. Add request-mapping assertions for coordinates, RA/Dec, FOV radius, duration and Julian Date. Use mocks for failure and timeout tests so they are deterministic.
- Run the project test suite and check the platform build result.

## Verification

- Exercise the real planner in Live Prediction Mode with the successfully tested Hanle/Andromeda request, confirm the loading state, wait for a real completed task, and verify that results contain genuine satellite identifiers plus returned source, epoch and retrieval time.
- Verify that live results are not labelled as demo data and that no synthetic identifiers appear.
- Exercise a mocked live failure and timeout, confirm helpful errors and that no new live plan is fabricated, then switch deliberately to Demo Mode and confirm “DEMO DATA” appears on generated results.
- Recheck existing routes, planner validation, schedule comparison, CSV export and the existing scheduler tests to ensure the audit does not regress working features.
- Report the provider test and browser verification separately; do not claim end-to-end success unless both complete successfully.
