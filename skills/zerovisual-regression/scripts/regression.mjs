#!/usr/bin/env node
import { runZerovisualCli } from '../../_shared/cli.mjs';

const rawArgs = process.argv.slice(2);
const forwardArgs = rawArgs[0] === 'regression' ? rawArgs.slice(1) : rawArgs;

runZerovisualCli('regression', forwardArgs);
