#!/usr/bin/env node
// `hexok-maintenance` bin: turn the Redis switch on or off from a shell or a
// deploy script. It is not in `exports`, so library code never imports it.
import { runCli } from './run-cli.js';

process.exitCode = await runCli(process.argv.slice(2), process.env, console);
