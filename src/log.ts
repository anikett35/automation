// One JSON line per event, so logs are easy to grep on the server (e.g. "session_lost").

type Fields = Record<string, unknown>;

function write(level: 'info' | 'warn' | 'error', event: string, fields: Fields = {}) {
  const clean: Fields = {};
  for (const [k, v] of Object.entries(fields)) clean[k] = v instanceof Error ? v.message : v;
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...clean });
  if (level === 'error') console.error(line);
  else console.log(line);
}

export const log = {
  info: (event: string, fields?: Fields) => write('info', event, fields),
  warn: (event: string, fields?: Fields) => write('warn', event, fields),
  error: (event: string, fields?: Fields) => write('error', event, fields),
};
