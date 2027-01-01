import { useMemo } from 'react';
import { Map as MapIcon } from 'lucide-react';
import type { AppState } from '../types';
import { buildLevelStateMap, roadmapLevels, type RoadmapLevel } from '../lib/curriculum';
import { BiomeMap } from './LearnMap';

interface LearnProps {
 state:AppState; terrainOverrides:Record<number,string>; onSelect:(level:RoadmapLevel)=>void;
}
export function Learn({state,terrainOverrides,onSelect}:LearnProps) {
 const levels=useMemo(()=>state.tree?roadmapLevels(state.tree):[],[state.tree]);
 const stateMap=useMemo(()=>buildLevelStateMap(levels,state.progress.masteredSubdivisionIds),[levels,state.progress.masteredSubdivisionIds]);
 const done=levels.filter(l=>stateMap[l.node.id]==='completed').length;
 return <main className="learn-fullscreen" data-testid="learn">
  <h1 className="sr-only">Learning path</h1>
  <div className="learn-float"><strong>{state.profile.skill}</strong><span>{done}/{levels.length} mastered</span></div>
  {levels.length ? <BiomeMap levels={levels} stateMap={stateMap} mode="learn" terrainOverrides={terrainOverrides} onSelect={onSelect}/> :
    <section className="empty-card"><h2><MapIcon size={18}/> No roadmap yet</h2></section>}
 </main>;
}
