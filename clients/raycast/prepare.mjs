import { mkdirSync, writeFileSync } from 'node:fs';
import { profile } from '@shoug-link/quick-links/profile';

const metadata = profile('raycast', process.env.SHOUG_LINK_RAYCAST_PUBLIC_METADATA);
mkdirSync('.generated',{recursive:true});
writeFileSync('.generated/profile.json', JSON.stringify(metadata));
