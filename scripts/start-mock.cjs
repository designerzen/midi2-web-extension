const { spawn } = require('node:child_process');
const electron = require('electron');
const env = { ...process.env, MIDI2_BRIDGE_MOCK: '1' }; delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.'], { stdio: 'inherit', env });
child.on('exit', code => process.exitCode = code);
