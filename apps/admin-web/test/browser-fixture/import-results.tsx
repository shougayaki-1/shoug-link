import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { ThemeProvider } from '@mui/material/styles';
import { theme } from '../../src/ui/theme.ts';
import { ImportResults } from '../../src/features/links/import/ImportResults.tsx';
import { CreatedUrls } from '../../src/features/links/import/CreatedUrls.tsx';
import type { Row } from '../../src/features/links/import/model.ts';

const rows:Row[]=Array.from({length:45},(_,i)=>({
  line:i+1, url:'https://destination.test/document/'+(i+1)+'?private=1', title:'資料 '+(i+1),key:'synthetic-'+i,
  state:i<25?'created':i<28?'retry':i<35?'ready':i<40?'existing':'invalid',
  ...(i<25 ? {result:'https://short.test/item-'+(i+1)} : {}),
}));
const fixture={copies:[] as string[]};
Object.defineProperty(window,'resultFixture',{value:fixture});
function App() {
  const [running, setRunning]=useState(false);
  return <ThemeProvider theme={theme}>
    <section style={{maxWidth:480,padding:8,overflowWrap:'anywhere'}}>
      <button onClick={()=>setRunning(value=>!value)}>合成進捗を切り替える</button>
      <CreatedUrls rows={rows} writeClipboard={async text=>{fixture.copies.push(text);}} />
      <ImportResults key={running?'running':'review'} rows={rows} current={running?rows[22]!.key:undefined} />
    </section>
  </ThemeProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
