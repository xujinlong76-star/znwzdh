# CI concurrency isolation PoC

This branch is an isolated, non-production proof of concept. It does not modify
`.github/workflows/ci.yml`, branch protection, or any required check on `main`.

## Candidate architecture under test

- Remove workflow-level concurrency from the main CI workflow.
- Give each expensive job its own job-level concurrency group.
- Include every matrix dimension in the group key; otherwise matrix siblings can
  cancel each other.
- Use a distinct group suffix for each job ID so unrelated jobs never collide.
- Keep the required aggregate job on `if: always()`; it must explicitly fail
  unless every dependency result is exactly `success`.
- Give the aggregate job its own per-PR concurrency group so a newer run can
  supersede a stale aggregate job. A superseded aggregate must conclude
  `cancelled`, never `success` or `skipped`.

The companion workflow `.github/workflows/ci-concurrency-poc.yml` implements a
small matrix (two shards), a singleton job, and a strict aggregate gate. Its
manual `workflow_dispatch` input supports `fail-matrix` and `skip-single` fault
injection; the default `none` path is the baseline. The aggregate has its own
per-PR concurrency group. It is intentionally not opened as a PR yet: doing so would enqueue more Actions work
while the repository already has queued/pending workflows and an old required
aggregate job waiting for a runner.

## Required runtime scenarios before adoption

1. Baseline: all matrix shards and singleton succeed; aggregate succeeds.
2. Matrix isolation: shard 1 and shard 2 run together; neither cancels its sibling.
3. Failure injection: dispatch with `fault=fail-matrix`; the aggregate must fail.
4. Skip injection: dispatch with `fault=skip-single`; the summary must run via
   `always()` and fail because the singleton result is `skipped`.
5. Supersession while running: push a newer commit to the same PR; old matching
   work is cancelled, new work starts, and old aggregate is cancelled or fails.
6. Supersession while queued: queue an old job, then a newer run; the new job
   replaces only its matching old job.
7. Cancellation propagation: cancel a dependency or supersede its run; the
   aggregate fails if it runs, or is itself cancelled. It must never report
   success for an incomplete run.
8. Matrix dimensions: confirm all shards have distinct concurrency groups.
9. Same-SHA rerun: confirm the latest check suite still exposes a blocking,
   non-success result until the new aggregate succeeds.

## Alternative: serialized workflow queue

Keep workflow-level concurrency but set `cancel-in-progress: false` and
`queue: max`. This avoids cancelling in-flight runs and preserves the strict
aggregate, but serializes the entire CI workflow, increases stale-run latency,
and can fill the bounded queue. It is not a queue-capacity remedy.

## External status reporter alternative

A dedicated GitHub App can publish a commit status (or App-owned check run) for
the latest SHA, reporting success only after every required job succeeds and
failure for cancellation, skip, timeout, or missing evidence. This requires
webhook processing, durable state, `statuses:write` or `checks:write`, and an
administrator to update the required-check source/context. A
`workflow_run`-triggered Actions job alone is not a sufficient required PR
check source; GitHub documents a restricted set of events for PR-required
workflow job checks.

## Current validation state

- YAML parses locally with Ruby's YAML parser.
- The PoC has not been run on GitHub Actions; runtime scenarios above remain
  unverified. A draft PR would be needed to trigger the `pull_request` event.
- Do not adopt this design until runtime scenarios 1-9 pass and the actual
  branch-protection required-check source is readable and verified.

## Runtime evidence contract (must be attached for each of scenarios 1-9)

Record the following for both the superseded and replacement run where applicable:
- commit SHA, workflow run ID, run attempt, workflow event, and check-suite ID;
- every matrix/singleton/summary job ID, job name, status, conclusion, and runner ID;
- every associated Check Run ID, status, conclusion, and App/source;
- timestamps for enqueue, job start, cancellation, and completion.

Acceptance is based on GitHub's final job/check-run state, not log text alone:

| Scenario | Required observed result | Reject the design if |
| --- | --- | --- |
| 1. Baseline | Both matrix shards and singleton are `success`; aggregate and its Check Run are `success`. | Any dependency is absent or aggregate passes without all three successes. |
| 2. Matrix isolation | Both shard jobs are independently created and complete; neither is cancelled by its sibling. | Either shard supersedes/cancels the other. |
| 3. Matrix failure | Injected shard is `failure`; aggregate is `failure`. | Aggregate or required Check Run reports `success`. |
| 4. Singleton skipped | Singleton is `skipped`; aggregate executes and is `failure`. | Aggregate is skipped or reports success. |
| 5. Running supersession | Old matching work is `cancelled`; replacement work runs; old aggregate is `cancelled` or `failure`; replacement aggregate succeeds only after its own dependencies succeed. | Old incomplete run has a successful aggregate/check. |
| 6. Queued supersession | Only the matching old job is superseded; replacement job is eventually assigned a runner; unrelated groups remain untouched. | A matrix sibling or unrelated job is cancelled, or the replacement remains indefinitely unassigned. |
| 7. Dependency cancellation | Cancelled dependency yields a failed aggregate if it executes, or a cancelled aggregate if the whole run is cancelled. | Any incomplete run's aggregate/check is successful. |
| 8. Matrix key uniqueness | Distinct shard identities map to distinct concurrency groups and both are observed in the same run. | Group keys omit a matrix dimension or collide. |
| 9. Same-SHA rerun | Latest attempt's suite/checks remain blocking until the latest aggregate succeeds; final latest attempt is fully successful. | A prior successful attempt masks an incomplete or cancelled latest attempt. |

Do not infer that a cancelled or skipped check is harmless from the aggregate job alone. Verify the exact required-check context/source after an administrator makes branch-protection data readable. Until all nine scenarios have attached evidence, the PoC remains non-production and must not be merged or substituted for main CI.

