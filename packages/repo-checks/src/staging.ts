import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function stagingConfigs(account:string, database:string, name:string) {
  if (!/^[a-f0-9]{32}$/.test(account) || !uuid.test(database) || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) throw Error('Invalid Staging identifiers');
  const common = {
    account_id:account,
    compatibility_date:'2026-02-05',
    workers_dev:false,
    preview_urls:false,
    observability:{enabled:false},
    logpush:false,
    send_metrics:false,
    d1_databases:[{binding:'CORE_DB',database_name:name,database_id:database}],
  };
  return {
    admin:{
      ...common, name:'shoug-link-admin-dev', main:'../../apps/admin-worker/dist/index.js',
      vars:{ADMIN_ORIGIN:'https://link-dev.shoug.org',ADMIN_API_ENABLED:'false',WEB_API_ENABLED:'false'},
    },
    redirect:{...common, name:'shoug-link-redirect-dev', main:'../../apps/redirect-worker/dist/index.js'},
  };
}

if (import.meta.main) {
  const configs=stagingConfigs(process.env.SL_STAGING_ACCOUNT_ID??'',process.env.SL_STAGING_CORE_ID??'',process.env.SL_STAGING_CORE_NAME??'');
  const root=join(process.cwd(),'private');
  mkdirSync(root,{recursive:true,mode:0o700});
  const directory=mkdtempSync(join(root,'staging-'));
  for (const [worker,config] of Object.entries(configs)) {
    writeFileSync(join(directory,worker+'.json'),JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
  }
  console.log(directory);
}
