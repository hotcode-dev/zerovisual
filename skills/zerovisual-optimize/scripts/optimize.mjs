#!/usr/bin/env node
import { runZerovisualCli } from '../../_shared/cli.mjs';

const rawArgs = process.argv.slice(2);
const subcommand = rawArgs[0] === 'estimate' ? 'estimate' : 'optimize';
const forwardArgs = rawArgs[0] === 'estimate' || rawArgs[0] === 'optimize' ? rawArgs.slice(1) : rawArgs;

runZerovisualCli(subcommand, forwardArgs);
