/**
 * Shared helpers for the agent debug suite.
 *
 * Fixtures under ./fixtures are agent traces in the format `OPENMAIC_AGENT_TRACE`
 * writes. A test replays one with `createReplayStreamFn`, so it runs the real agent
 * code without a model or a key. `UPDATE_AGENT_FIXTURES=1 pnpm test:agents` records
 * the fixtures again from the scripted model replies in each test; a trace recorded
 * from a real model run can be dropped in the same way.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  createMemoryTraceSink,
  parseTrace,
  type AgentTraceEvent,
  type AgentTraceSink,
} from '@/lib/agent/debug/trace';

export const FIXTURES = join(__dirname, 'fixtures');

export function fixturePath(name: string): string {
  return join(FIXTURES, `${name}.jsonl`);
}

/**
 * Load a fixture, recording it first when it is missing or `UPDATE_AGENT_FIXTURES` is set.
 * `record` runs the agent against scripted replies with the given trace sink.
 */
export async function recordedFixture(
  name: string,
  record: (sink: AgentTraceSink) => Promise<void>,
): Promise<AgentTraceEvent[]> {
  const path = fixturePath(name);
  if (process.env.UPDATE_AGENT_FIXTURES || !existsSync(path)) {
    const sink = createMemoryTraceSink();
    await record(sink);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      sink.events.map((event) => JSON.stringify(stable(event))).join('\n') + '\n',
    );
  }
  return parseTrace(readFileSync(path, 'utf8'));
}

/** Drop wall-clock values so a re-recorded fixture only changes when behavior does. */
function stable(event: AgentTraceEvent): AgentTraceEvent {
  if (event.type === 'trace_start') return { ...event, startedAt: '2027-01-01T00:00:00.000Z' };
  return {
    ...event,
    startedAt: '2027-01-01T00:00:00.000Z',
    timing: { durationMs: 0 },
    request: {
      ...event.request,
      toolResults: event.request.toolResults.map(({ durationMs: _durationMs, ...rest }) => rest),
    },
    message: { ...event.message, timestamp: 0, durationMs: undefined } as typeof event.message,
  };
}
