import {readFileSync} from 'node:fs';
import {reviewHostLayout, sceneClearances} from './video/host-layout.mjs';

const project = JSON.parse(readFileSync(0, 'utf8'));
const layout = reviewHostLayout(project);
const clearances = project.scenes.map(scene => sceneClearances(layout.events, scene, project));
console.log(JSON.stringify({...layout, clearances}));
