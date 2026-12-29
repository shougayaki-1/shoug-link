import Box from '@mui/material/Box';
import Checkbox from '@mui/material/Checkbox';
import Typography from '@mui/material/Typography';
import type { Row } from './model.ts';

const labels = {
  ready:'登録予定', duplicate:'入力内で重複', invalid:'無効', retry:'要再試行',
  created:'作成済み', skipped:'選択外', existing:'登録済みのため除外',
};

export function ImportRows({ rows, toggle, locked, current }: {
  rows: Row[]; toggle?: (key:string) => void; locked?: boolean; current?: string;
}) {
  return <Box component="ol" aria-label="行ごとの登録内容" sx={{ listStyle:'none', p:0, m:0, minWidth:0 }}>
    {rows.map(row => {
      const canSelect = toggle && (row.state === 'ready' || row.state === 'skipped');
      const label = current === row.key ? '登録中…' : labels[row.state];
      const color = row.state === 'invalid' || row.state === 'retry' ? 'error'
        : row.state === 'created' ? 'success.main' : 'text.primary';
      const hidden = /[?#]/.test(row.url);
      return <Box key={row.key} component="li" sx={{ borderTop:1,borderColor:'divider' }}>
        <Box component={canSelect ? 'label' : 'div'} sx={{ display:'flex', alignItems:'flex-start',
          minHeight:48, py:1, cursor:canSelect && !locked ? 'pointer' : 'default' }}>
          {canSelect && <Checkbox disabled={locked} checked={row.state==='ready'} onChange={() => toggle(row.key)}
            slotProps={{input:{'aria-label':row.line+'行目を登録'}}} sx={{ minWidth:48,minHeight:48 }} />}
          <Box component="span" sx={{ minWidth:0, display:'grid', gap:0.25, alignSelf:'center' }}>
            <Typography component="span" variant="subtitle2" color={color}>{row.line}行目・{label}</Typography>
            {row.title && <Typography component="span" variant="body2" dir="auto">{row.title}</Typography>}
            {row.url && <Typography component="span" variant="body2" color="text.secondary" dir="ltr">
              {row.url.split(/[?#]/,1)[0]}{hidden && '（パラメーター等を省略）'}
            </Typography>}
            {row.reason && <Typography component="span" variant="body2" color="text.secondary">{row.reason}</Typography>}
            {row.result && <Typography component="span" variant="body2" dir="ltr" sx={{ userSelect:'all' }}>
              {row.result}
            </Typography>}
          </Box>
        </Box>
      </Box>;
    })}
  </Box>;
}
