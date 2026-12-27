import { NO_CAPTURE_RESTRICTIONS, uuidV7, type CoreD1 } from '@shoug-link/core-db';
import { JobStore, now, sourceMatches, type Target } from './storage.js';
import type { Observation } from './health.js';

const day=86_400_000;
const eligible=`l.status='active' AND (l.starts_at IS NULL OR l.starts_at<=${now})
  AND (l.expires_at IS NULL OR l.expires_at>${now})`;
const sameTarget=`EXISTS(SELECT 1 FROM link_versions v WHERE v.link_id=l.id AND v.version=h.source_revision
  AND json_extract(v.snapshot_json,'$.destinationUrl')=l.destination_url)`;
type Previous={last_check_id:string;consecutive_failures:number;alerted:number;same:number};

export class HealthStore extends JobStore {
  constructor(db:CoreD1) {super(db,'health');}

  // First checks use a stable slot within 24 hours of creation. A manual
  // check resets the 24-hour interval for this target.
  async stage() {
    const slot=`(instr('0123456789abcdef',substr(l.id,-1))-1)*${day/16}`;
    return this.s(`INSERT INTO jobs(id,type,payload_json,status,scheduled_at,dispatch_at,created_at,updated_at)
      SELECT ?,'health',json_object('schemaVersion',1,'linkId',l.id,'revision',l.revision),
        'queued',${now},${now},${now},${now}
      FROM links l LEFT JOIN link_health h ON h.link_id=l.id AND h.target_key='primary'
      WHERE ${eligible} AND ${NO_CAPTURE_RESTRICTIONS} AND CASE
        WHEN h.id IS NULL THEN l.created_at+${slot}<=${now}
        WHEN ${sameTarget} THEN h.checked_at+${day}<=${now}
        ELSE 1 END
      AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.type='health' AND j.status IN ('queued','running')
        AND json_extract(j.payload_json,'$.linkId')=l.id AND json_extract(j.payload_json,'$.revision')=l.revision)
      ORDER BY l.updated_at,l.id LIMIT 1 ON CONFLICT DO NOTHING RETURNING id`,uuidV7(Date.now())).first();
  }

  async record(job:Target,observation:Observation,code:number|null) {
    const {id,token,attempts,source,payload:{linkId,revision}}=job;
    const prior=await this.s(`SELECT h.last_check_id,h.consecutive_failures,h.alerted,${sameTarget} AS same
      FROM link_health h JOIN links l ON l.id=h.link_id WHERE h.link_id=? AND h.target_key='primary'`,
    linkId).first<Previous>();
    const alerted=Boolean(prior?.same && prior.alerted);
    const failures=observation==='missing' ? (prior?.same ? prior.consecutive_failures : 0)+1 : 0;
    const status=failures>=2 ? 'broken' : observation==='healthy' || observation==='timeout' ? observation : 'unconfirmed';
    const nextAlert=status==='healthy' ? false : status==='broken' || alerted;
    const notify=nextAlert===alerted ? null : nextAlert ? 'link.unhealthy' : 'link.recovered';
    const retry=failures===1 || observation==='transient' || observation==='timeout';
    const delay=retry && attempts<3 ? 60*5**(attempts-1) : 0;
    const checkId=uuidV7(Date.now());
    const current=`l.id=? AND l.revision=? AND ${sourceMatches('?')} AND l.destination_url=? AND ${eligible}`;
    const match=[linkId,revision,revision,source];
    // Each subsequent insert requires the preceding write. If a statement is
    // suppressed, or the lease expires inside the batch, the NOT NULL status
    // fence aborts it. No link settings or publication state are touched.
    const writes=[
      this.s(`INSERT INTO link_health(id,link_id,target_key,source_revision,status,status_code,
          consecutive_failures,alerted,last_check_id,checked_at)
        SELECT l.id,l.id,'primary',l.revision,?,?,?,?,?,${now} FROM links l JOIN jobs j
          ON j.id=? AND j.status='running' AND j.lease_token=? AND j.lease_until>${now}
        WHERE ${current} AND (SELECT last_check_id FROM link_health WHERE id=l.id) IS ?
        ON CONFLICT(id) DO UPDATE SET source_revision=excluded.source_revision,status=excluded.status,
          status_code=excluded.status_code,consecutive_failures=excluded.consecutive_failures,
          alerted=excluded.alerted,last_check_id=excluded.last_check_id,checked_at=excluded.checked_at`,
      status,code,failures,Number(nextAlert),checkId,id,token,...match,prior?.last_check_id??null),
      this.s(`INSERT INTO health_checks(id,health_id,job_id,attempt,source_revision,result,status_code,checked_at)
        SELECT last_check_id,id,?,?,source_revision,status,status_code,checked_at FROM link_health
        WHERE changes()=1 AND id=? AND last_check_id=?`,id,attempts,linkId,checkId),
    ];
    if (notify) writes.push(this.s(`INSERT INTO outbox_events(id,event_type,resource_id,payload_json,created_at)
      SELECT ?,?,?,json_object('schemaVersion',1,'linkId',?,'revision',?,'status',result),checked_at
      FROM health_checks WHERE changes()=1 AND id=?`,uuidV7(Date.now()),notify,linkId,linkId,revision,checkId));
    writes.push(this.s(`UPDATE jobs SET status=CASE
        WHEN changes()=1 AND lease_until>${now} THEN ?
        WHEN changes()=0 AND NOT EXISTS(SELECT 1 FROM links l WHERE ${current}) THEN 'superseded'
        ELSE NULL END,lease_token=NULL,lease_until=NULL,scheduled_at=${now}+?,dispatch_at=${now}+?,updated_at=${now}
      WHERE id=? AND status='running' AND lease_token=? AND (changes()=1 OR lease_until>${now})`,
    delay?'queued':'completed',...match,delay*1000,delay*1000+60_000,id,token));
    const result=await this.db.batch(writes);
    if (result.length!==writes.length || result.some(row=>!row.success)) throw Error('health-storage');
    return result[0]?.meta.changes===1 && result.at(-1)?.meta.changes===1 ? delay : 0;
  }
}

// Maintenance is bounded, independent of checking, and never deletes pending
// jobs, current status, link versions or undelivered notification events.
export async function pruneHealthHistory(db:CoreD1) {
  const [result]=await db.batch([db.prepare(`DELETE FROM health_checks WHERE id IN
    (SELECT id FROM health_checks WHERE checked_at<${now}-${90*day} ORDER BY checked_at,id LIMIT 100)`)]);
  if (!result?.success) throw Error('health-retention');
  return result.meta.changes;
}
