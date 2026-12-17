import fs from 'node:fs';

// Node's watch process survives a failed API import. Record the actual child.
fs.writeFileSync('.local/dev-api.pid', process.env.SUSLIDE_DEV_SUPERVISOR + ' ' + process.pid);
