// Preloaded with `node --require` to record which native addons a command loads. At exit it
// appends one JSON line with the file names to the file named by DOWSE_TRACE_FILE. verify-pack
// uses it to show that keyword-only commands never load the ONNX runtime.
'use strict';
const fs = require('node:fs');

const loaded = [];
const original = process.dlopen;
process.dlopen = function dlopen(module, filename, ...rest) {
  loaded.push(String(filename));
  return original.call(this, module, filename, ...rest);
};
process.on('exit', () => {
  const file = process.env.DOWSE_TRACE_FILE;
  if (file) fs.appendFileSync(file, `${JSON.stringify(loaded)}\n`);
});
