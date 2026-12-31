import { useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';

export function Disclosure({name,title,children,initial=false}:{name:string;title:string;children:ReactNode;initial?:boolean}) {
  const [open,setOpen]=useState(initial);
  return <Box component="details" data-analytics-disclosure={name} open={open}
    onToggle={(event:{currentTarget:HTMLDetailsElement})=>setOpen(event.currentTarget.open)}
    sx={{minWidth:0,'& > summary':{cursor:'pointer',py:1,minHeight:44,color:'primary.main',fontWeight:550,
      display:'list-item',listStyle:'revert',fontSize:'0.875rem'},'& > summary:focus-visible':{outline:'2px solid',outlineColor:'primary.main'}}}>
    <summary>{title}</summary>
    {open && children}
  </Box>;
}
