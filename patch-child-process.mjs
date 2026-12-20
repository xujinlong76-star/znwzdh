import childProcess from 'node:child_process';

const origExec = childProcess.exec;
childProcess.exec = function (cmd, ...rest) {
  if (typeof cmd === 'string' && cmd.trim().startsWith('net use')) {
    const cb = typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1] : null;
    if (cb) cb(null, '', null);
    return;
  }
  return origExec.call(childProcess, cmd, ...rest);
};
