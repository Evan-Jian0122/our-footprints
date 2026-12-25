import {build} from 'esbuild';
import {mkdir,cp} from 'node:fs/promises';
await mkdir('dist/assets',{recursive:true});
await build({entryPoints:['src/main.tsx'],bundle:true,minify:true,jsx:'automatic',target:'es2022',outfile:'dist/assets/app.js',define:{'process.env.NODE_ENV':'"production"'}});
await cp('public','dist',{recursive:true});
await cp('index.html','dist/index.html');
