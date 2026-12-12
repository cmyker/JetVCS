'use strict';

// Git interprets a successful editor exit as permission to run its current
// todo. Abort the rebase if JetVCS cannot supply the reviewed plan.
const fs = require('node:fs');
const target = process.argv[2];
const src = process.env.JETVCS_TODO;
if (!target || !src) throw new Error('Missing JetVCS rebase plan or Git sequence file.');
fs.copyFileSync(src, target);
