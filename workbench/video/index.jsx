import React from 'react';
import {Composition, registerRoot} from 'remotion';
import {Film} from './film';

function Root() {
  return <Composition id="WorkbenchVideo" component={Film} width={1080} height={1920} fps={30}
    durationInFrames={30} defaultProps={{project: {scenes: [], captions: [], fps: 30}, frames: 30}}
    calculateMetadata={({props}) => ({durationInFrames: props.frames, width: props.project.width || 1080,
      height: props.project.height || 1920})} />;
}

registerRoot(Root);
