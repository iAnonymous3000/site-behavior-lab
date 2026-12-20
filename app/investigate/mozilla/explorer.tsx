"use client";

import { useEffect, useRef, useState } from "react";
import type { Journey } from "@/lib/v3/journey/evidence";
import { JourneyReview } from "../journey";
import s from "../investigate.module.css";

type Study = {id:string; title:string; file:Journey; pages:string[]; digest:string};

/** Public evidence links may only select a visit included in the build.
 * No input here selects a URL, issues a fetch or reads a user's case. */
export function Explorer({studies}:{studies:Study[]}) {
  const [view,setView] = useState({study:studies[0],initial:"",rev:0});
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    const jump = () => {
      const target = /^#trial-(controls|notices|withdrawal)-(\d{1,2})-(\d)$/.exec(window.location.hash);
      if(!target) return;
      const study = studies.find(s=>s.id===target[1]);
      const p = Number(target[2])-1, v = Number(target[3])-1;
      if(!study?.file.profiles[p]?.visits[v]) return;
      setView(prev=>({study,initial:"/profiles/"+p+"/visits/"+v,rev:prev.rev+1}));
    };
    const repeat = (event: MouseEvent) => {
      const a = event.target instanceof Element && event.target.closest("a");
      if(a && a.hash && a.hash===window.location.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey) jump();
    };
    jump();
    window.addEventListener("hashchange",jump);
    document.addEventListener("click",repeat);
    return ()=>{
      window.removeEventListener("hashchange",jump);
      document.removeEventListener("click",repeat);
    };
  },[studies]);
  const {study,initial,rev} = view;
  return <section className={s.explorer} id="evidence" aria-labelledby="case-title">
    <div className={s.kicker}>Inspect the evidence</div>
    <h2 id="case-title" tabIndex={-1} ref={title}>Follow a visit from start to finish</h2>
    <p>Each test starts profile numbering at 1. Evidence paths start at 0. Pick a test, then open a question or select a count.</p>
    <div className={s.choices} role="group" aria-label="Choose a test">
      {studies.map(row=><button key={row.id} type="button" aria-pressed={row.id===study.id} onClick={()=>{
        setView(v=>({study:row,initial:"",rev:v.rev+1}));
        if(window.location.hash.startsWith("#trial-"))history.replaceState(history.state,"","#evidence");
      }}>{row.title}</button>)}
    </div>
    <JourneyReview file={study.file} names={study.pages} digest={study.digest} initial={initial} key={rev} />
    <a href="#report">Back to the investigation ↑</a>
  </section>;
}
