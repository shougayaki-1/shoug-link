import { run } from './commands.js';
import { copy, stdin, withSession } from './native.js';

process.exitCode = await run(process.argv.slice(2), {
  out: text => { process.stdout.write(text); },
  err: text => { process.stderr.write(text); },
  copy, stdin,
  login: () => withSession(session => session.login()),
  logout: () => withSession(session => session.logout()),
  withApi: task => withSession(async session => task(await session.api())),
});
