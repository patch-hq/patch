// What a host below TYPED_JOB_PROTOCOL is sent for a job's fire. It does not read the `source`
// fields (`name`, `autonomy`, `event`) and does not frame the message itself, so the whole text
// goes in the message and the row is drawn from the `webhook` key it knows. Delete this file,
// its one call in `HostLink.sendTo` and `webhook` on the job source when the minimum host
// protocol passes TYPED_JOB_PROTOCOL.

import { TYPED_JOB_PROTOCOL, type JobSource, type WireEvent } from '@patch/wire';

const COMMAND = /^\/[A-Za-z0-9][\w:-]*(?=\s|$)/;

function wholeText(text: string, { autonomy, event }: JobSource): string {
  const body =
    event === undefined
      ? text
      : `${text}\n\nTrigger event:\n\`\`\`json\n${JSON.stringify(event, null, 2)}\n\`\`\``;
  if (autonomy === undefined || body === '') return body;
  const command = COMMAND.exec(body)?.[0];
  return command === undefined
    ? `${autonomy}\n\n${body}`
    : `${command}\n\n${autonomy}${body.slice(command.length)}`;
}

function oldSource({ jobId, name, event }: JobSource): JobSource {
  const sender = (event?.webhook as { name?: unknown } | undefined)?.name;
  return {
    kind: 'job',
    jobId,
    ...(typeof sender === 'string' && name !== undefined
      ? { webhook: { sender, line: name } }
      : {}),
  };
}

/** The event as a host on `protocol` reads it: a job's fire carries its whole text. Sending it twice changes nothing more. */
export function forHostProtocol(event: WireEvent, protocol: number): WireEvent {
  if (protocol >= TYPED_JOB_PROTOCOL) return event;
  if (
    event.type === 'chat.input' &&
    event.source?.kind === 'job' &&
    event.source.name !== undefined
  ) {
    return {
      ...event,
      message: wholeText(event.message, event.source),
      source: oldSource(event.source),
    };
  }
  if (event.type === 'chat.spawn_request' && event.source?.kind === 'job') {
    const { source, prompt, ...rest } = event;
    return {
      ...rest,
      ...(prompt !== undefined ? { prompt: wholeText(prompt, source) } : {}),
    };
  }
  return event;
}
