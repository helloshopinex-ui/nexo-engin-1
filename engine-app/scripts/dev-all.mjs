/**
 * Runs the Vite dev server and the AI orchestrator together, forwarding each
 * child's output. `npm run dev` alone still works (AI calls then fail with a
 * clear "AI server offline" message in the UI).
 */
import { spawn } from 'node:child_process';

const children = [
  { name: 'ai', cmd: 'node', args: ['server/index.mjs'] },
  { name: 'vite', cmd: 'npx', args: ['vite', '--host', '0.0.0.0'] },
];

const procs = children.map(({ name, cmd, args }) => {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const tag = `[${name}]`;
  const pipe = (stream, target) =>
    stream.on('data', (d) => {
      for (const line of d.toString().split('\n')) if (line.trim()) target.write(`${tag} ${line}\n`);
    });
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    process.stdout.write(`${tag} exited with code ${code}\n`);
    if (code) process.exitCode = code;
  });
  return child;
});

const shutdown = () => {
  for (const p of procs) {
    try { p.kill('SIGTERM'); } catch { /* ignore */ }
  }
};
process.on('SIGINT', () => { shutdown(); process.exit(0); });
process.on('SIGTERM', () => { shutdown(); process.exit(0); });
