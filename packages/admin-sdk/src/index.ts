import {updateFolderInput,updateTagInput,classificationReceipt} from '@shoug-link/admin-contract/links';
import {analyticsPeriod,analyticsReport,type AnalyticsReport} from '@shoug-link/admin-contract/analytics';
import {rulesInput,rulesView,rulesMatch,simulationInput,simulationResult,evaluateRules,
  type RulesInput,type RuleContext} from '@shoug-link/admin-contract/rules';
export type {RuleContext, RulesInput, RulesView, DraftRule} from '@shoug-link/admin-contract/rules';
import { decodeAdminError, isAccessBearerToken, type AdminError } from '@shoug-link/admin-contract';
import {
  passwordStatus, setPasswordInput, type SetPasswordInput,
  resetUsageInput, setUsageInput, usageReceipt, usageView, type ResetUsageInput, type SetUsageInput,
  isPublicShortUrl, aliasPage, aliasReceipt, createAliasInput, domainPage, updateAliasInput, type CreateAlias, type UpdateAlias,
  createFolderInput, createTagInput, folder, tag,
  folderPage, tagPage, pageQuery, type CreateLink, type UpdateLink, type ListQuery, type LinkBody, type DetailedLinkBody, type LinkPage,
  type LinkVersion, type LinkVersionPage, historyQuery, historyPage, historyDetail, versionSummary,
  replaceTagsInput, createInput, updateInput, listInput, linkId, link, detailedLink, linkPage,
} from '@shoug-link/admin-contract/links';

export {
  type CreateAlias, type UpdateAlias, type LinkAlias, type PublicDomain,
  type SetPasswordInput, type PasswordStatus,
  type SetUsageInput, type ResetUsageInput, type UsageView, type UsageReceipt,
  compareLinkVersions, type LinkVersion, type LinkVersionSummary, type LinkVersionPage, type VersionChange,
} from '@shoug-link/admin-contract/links';
export { isAccessBearerToken };
export type { CreateLink, UpdateLink, LinkPage };
export type UpdateFolder = ReturnType<typeof updateFolderInput.parse>;
export type UpdateTag = ReturnType<typeof updateTagInput.parse>;
export type CreateFolder = ReturnType<typeof createFolderInput.parse>;
export type CreateTag = ReturnType<typeof createTagInput.parse>;
export type ListLinks = Omit<ListQuery, 'limit' | 'favorite'> & { limit?: number; favorite?: boolean };
export type ListLinkVersions = Pick<ListLinks, 'limit' | 'cursor'>;
export type Link = LinkBody & { etag: string };
export type DetailedLink = DetailedLinkBody & { etag: string };
export type Write = { idempotencyKey: string; ifMatch: string };

export interface AdminOptions {
  /** Trusted configuration, never a user-supplied link. */
  origin: string;
  accessToken: () => Promise<string>;
  /** Must atomically replace the same principal's token for subsequent accessToken calls. */
  refresh?: () => Promise<void>;
  transport?: (request: Request) => Promise<Response>;
}

type Failure = AdminError | { kind: 'invalid-input' | 'invalid-response' | 'authentication' | 'transport' };

export class AdminApiError extends Error {
  readonly #failure: Failure;
  constructor(failure: Failure) {
    super(failure.kind);
    this.#failure = failure;
  }
  get failure() { return this.#failure; }
}

function input(condition: unknown): asserts condition {
  if (!condition) throw new AdminApiError({ kind: 'invalid-input' });
}

const invalid = () => new AdminApiError({ kind: 'invalid-response' });
const strongTag = /^"[!#-~]{1,256}"$/;

function webUrl(value: string) {
  if (value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && url.href.length <= 4096 &&
    (url.protocol === 'https:' || url.protocol === 'http:');
}

function safeLink(value: LinkBody) {
  return isPublicShortUrl(value) && webUrl(value.destinationUrl);
}

// Match the daily projection. Only a complete, unsampled day supplies a
// zero when there was no observation. A missing day never supplies counts.
function consistentDay({status,sampled,clicks,botClicks}:AnalyticsReport['daily'][number]) {
  if (status==='missing' || status==='unrecorded')
    return sampled===null && clicks===null && botClicks===null;
  if (sampled===null) return false;
  const complete=status==='complete' && !sampled;
  if (clicks===null) return !complete && botClicks===null;
  return (clicks>0 || complete) && botClicks!==null && botClicks<=clicks;
}

async function readText(response: Response, limit: number) {
  const stream = response.body?.getReader();
  if (!stream) return '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) return text + decoder.decode();
      limit -= value.byteLength;
      if (limit < 0) throw invalid();
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    void stream.cancel().catch(() => {});
    throw invalid();
  } finally {
    stream.releaseLock();
  }
}

type Operation = {
  resource?: 'folders'|'tags'|'domains';
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  key?: string;
  body?: object;
  ifMatch?: string;
};

export function createAdminClient(options: AdminOptions) {
  const { origin, accessToken, refresh, transport = (r: Request) => fetch(r) } = options;
  input(typeof origin === 'string' && URL.canParse(origin) &&
    new URL(origin).protocol === 'https:' && new URL(origin).origin === origin);

  // A late 401 from an older request must not rotate a refresh token a second time.
  let generation = 0;
  let refreshing: Promise<void> | undefined;
  async function send({ resource, method, path, key, body, ifMatch }: Operation) {
    const headers = new Headers({ Accept: 'application/json, application/problem+json' });
    if (method !== 'GET') {
      input(typeof key === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(key));
      headers.set('Idempotency-Key', key);
      if (path !== '') {
        input(typeof ifMatch === 'string' && strongTag.test(ifMatch));
        headers.set('If-Match', ifMatch);
      }
    }
    const payload = JSON.stringify(body);
    if (payload) headers.set('Content-Type', 'application/json');
    for (let attempt = 0; ; attempt++) {
      let started: number;
      try {
        let token: string;
        // Capture the generation after waiting. If a rotation overlapped the
        // async credential read, discard that read before sending anything.
        do {
          while (refreshing) await refreshing;
          started = generation;
          token = await accessToken();
        } while (generation !== started || refreshing);

        if (!isAccessBearerToken(token)) throw Error();
        headers.set('Authorization', 'Bearer ' + token);
      } catch {
        throw new AdminApiError({ kind: 'authentication' });
      }
      let response: Response;
      try {
        response = await transport(new Request(origin + '/api/v1/' + (resource ?? 'links') + path, {
          method, headers, body: payload, redirect: 'error', cache: 'no-store',
          credentials: 'omit', referrerPolicy: 'no-referrer',
        }));
      } catch {
        throw new AdminApiError({ kind: 'transport' });
      }
      if (response.status === 401 && refresh && !attempt) {
        void response.body?.cancel().catch(() => {});
        try {
          if (generation === started) {
            refreshing ??= Promise.resolve().then(refresh).then(() => { generation++; })
              .finally(() => { refreshing = undefined; });
            await refreshing;
          }
        } catch {
          throw new AdminApiError({ kind: 'authentication' });
        }
        continue;
      }
      const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
      if (!response.ok) {
        let text = '';
        if (type === 'application/problem+json') text = await readText(response, 65536).catch(() => '');
        else void response.body?.cancel().catch(() => {});
        throw new AdminApiError(decodeAdminError(response.status, type ?? null, text));
      }
      const created = method === 'POST' && (path === '' || path.endsWith('/duplicate') || path.endsWith('/aliases'));
      if (response.status !== (created ? 201 : 200) || type !== 'application/json') {
        void response.body?.cancel().catch(() => {});
        throw invalid();
      }
      try {
        const data: unknown = JSON.parse(await readText(response, 16 * 1024 * 1024));
        return { data, etag: response.headers.get('ETag') };
      } catch {
        throw invalid();
      }
    }
  }

  function itemPath(id: string) {
    input(linkId.safeParse(id).success);
    return '/' + id;
  }

  async function single(op: Operation, id?: string): Promise<Link> {
    const { data, etag } = await send(op);
    const result = link.safeParse(data);
    if (!result.success || !safeLink(result.data) || (id && result.data.id !== id) || !etag || !strongTag.test(etag)) throw invalid();
    return { ...result.data, etag };
  }

  async function change(method: 'PATCH' | 'DELETE' | 'POST' | 'PUT', id: string, write: Write, body?: UpdateLink, version?:number): Promise<DetailedLink> {
    const path = itemPath(id) + (version===undefined?'':'/versions/'+version) + (method==='PUT'?'/tags':method==='POST'?'/restore':'');
    const { data, etag } = await send({ method, path, body, key: write?.idempotencyKey, ifMatch: write?.ifMatch });
    const result = detailedLink.safeParse(data);
    if (!result.success || !safeLink(result.data) || result.data.id !== id || !etag || !strongTag.test(etag)) throw invalid();
    return { ...result.data, etag };
  }

  async function classifications(resource:'folders'|'tags',filters:ListLinkVersions) {
    const query=pageQuery.safeParse({...filters,limit:filters.limit?.toString()});
    input(query.success);
    const params=new URLSearchParams();
    if (query.data.limit) params.set('limit',query.data.limit);
    if (query.data.cursor) params.set('cursor',query.data.cursor);
    const {data}=await send({resource,method:'GET',path:params.size?'?'+params:''});
    const result=(resource==='folders'?folderPage:tagPage).safeParse(data);
    if (!result.success || result.data.items.length>Number(query.data.limit??50) ||
        (result.data.nextCursor!==null && (!result.data.items.length ||
          result.data.nextCursor===query.data.cursor || !pageQuery.shape.cursor.safeParse(result.data.nextCursor).success))) throw invalid();
    return result.data;
  }

  function pagePath(filters:ListLinkVersions) {
    const query=pageQuery.safeParse({...filters,limit:filters.limit?.toString()});
    input(query.success);
    const params=new URLSearchParams();
    if (query.data.limit) params.set('limit',query.data.limit);
    if (query.data.cursor) params.set('cursor',query.data.cursor);
    return params.size?'?'+params:'';
  }

  function validPage(page:{items:Array<{id:string}>;nextCursor:string|null},filters:ListLinkVersions,prefix:string) {
    const ids=page.items.map(item=>item.id);
    return ids.length<=(filters.limit??50) &&
      ids.every((id,index)=>index===0 ? (!filters.cursor || id>filters.cursor.slice(prefix.length)) : id>ids[index-1]!) &&
      (page.nextCursor===null || (ids.length>0 && page.nextCursor===prefix+ids.at(-1)));
  }

  async function aliasChange(id:string,method:'POST'|'PATCH'|'DELETE',write:Write,aliasId?:string,values?:CreateAlias|UpdateAlias) {
    const path=itemPath(id)+'/aliases'+(method==='POST'?'':itemPath(aliasId!));
    const body=method==='POST'?createAliasInput.safeParse(values):method==='PATCH'?updateAliasInput.safeParse(values):null;
    input(!body || body.success);
    const {data,etag}=await send({method,path,key:write?.idempotencyKey,ifMatch:write?.ifMatch,body:body?.data});
    const result=aliasReceipt.safeParse(data);
    if (!result.success || result.data.linkId!==id || etag!==`"sl-${id}-v${result.data.revision}"` ||
        write.ifMatch!==`"sl-${id}-v${result.data.revision-1}"`) throw invalid();
    const {alias}=result.data;
    if ((aliasId && alias.id!==aliasId) || (method==='DELETE')!==(alias.deletedAt!==null) ||
        (values && 'domainId' in values && (values.domainId!==alias.domainId || alias.slug!==values.slug.toLowerCase() || !alias.enabled)) ||
        (values && 'enabled' in values && values.enabled!==alias.enabled)) throw invalid();
    return {...result.data,etag};
  }

  async function changeClassification(resource:'folders'|'tags',id:string,write:Write,body?:object) {
    const {data}=await send({resource,method:body?'PATCH':'DELETE',path:itemPath(id),
      key:write.idempotencyKey,ifMatch:write.ifMatch,body});
    const result=classificationReceipt.safeParse(data);
    if (!result.success || result.data.id!==id) throw invalid();
    return result.data;
  }

  async function passwordOperation(id: string, method: 'GET' | 'PUT' | 'DELETE', write?: Write, inputValues?: SetPasswordInput) {
    const body = method === 'PUT' ? setPasswordInput.safeParse(inputValues) : null;
    input(!body || body.success);
    const { data, etag } = await send({ method, path: itemPath(id) + '/password',
      key: write?.idempotencyKey, ifMatch: write?.ifMatch, body: body?.data });
    const result = passwordStatus.safeParse(data);
    if (!result.success || result.data.linkId !== id || etag !== `"sl-${id}-v${result.data.revision}"` ||
      (method !== 'GET' && (write?.ifMatch !== `"sl-${id}-v${result.data.revision - 1}"` ||
        (method === 'PUT') !== result.data.passwordProtected))) throw invalid();
    return { ...result.data, etag };
  }

  async function usageChange(id: string, method: 'PUT' | 'DELETE' | 'POST', write: Write, values?: SetUsageInput | ResetUsageInput) {
    const body = method === 'PUT' ? setUsageInput.safeParse(values)
      : method === 'POST' ? resetUsageInput.safeParse(values) : null;
    input(!body || body.success);
    const path = itemPath(id) + '/usage-limit' + (method === 'POST' ? '/reset' : '');
    const { data, etag } = await send({ method, path, key: write?.idempotencyKey, ifMatch: write?.ifMatch, body: body?.data });
    const result = usageReceipt.safeParse(data);
    if (!result.success || result.data.linkId !== id || etag !== `"sl-${id}-v${result.data.revision}"` ||
      write.ifMatch !== `"sl-${id}-v${result.data.revision - 1}"` ||
      (method === 'DELETE') !== (result.data.usageLimit === null) ||
      (body?.success && 'maxCount' in body.data && (result.data.usageLimit?.maxCount !== body.data.maxCount ||
        result.data.usageLimit?.requiresConfirmation !== body.data.requiresConfirmation))) throw invalid();
    return { ...result.data, etag };
  }

  return {
    getLinkPasswordStatus: (id: string) => passwordOperation(id, 'GET'),
    setLinkPassword: (id: string, values: SetPasswordInput, write: Write) => passwordOperation(id, 'PUT', write, values),
    removeLinkPassword: (id: string, write: Write) => passwordOperation(id, 'DELETE', write),
    async getUsageLimit(id: string) {
      const { data, etag } = await send({ method: 'GET', path: itemPath(id) + '/usage-limit' });
      const result = usageView.safeParse(data);
      if (!result.success || result.data.linkId !== id || etag !== `"sl-${id}-v${result.data.revision}"`) throw invalid();
      return { ...result.data, etag };
    },
    setUsageLimit: (id: string, values: SetUsageInput, write: Write) => usageChange(id, 'PUT', write, values),
    deleteUsageLimit: (id: string, write: Write) => usageChange(id, 'DELETE', write),
    resetUsageLimit: (id: string, values: ResetUsageInput, write: Write) => usageChange(id, 'POST', write, values),
    async getLinkRules(id:string) {
      const {data,etag}=await send({method:'GET',path:itemPath(id)+'/rules'});
      const parsed=rulesView.safeParse(data);
      if (!parsed.success || parsed.data.linkId!==id || etag!==`"sl-${id}-v${parsed.data.revision}"`) throw invalid();
      return {...parsed.data,etag};
    },
    async replaceLinkRules(id:string,values:RulesInput,write:Write) {
      const body=rulesInput.safeParse(values);
      input(body.success);
      const {data,etag}=await send({method:'PUT',path:itemPath(id)+'/rules',key:write?.idempotencyKey,
        ifMatch:write?.ifMatch,body:body.data});
      const result=rulesView.safeParse(data);
      if (!result.success || result.data.linkId!==id || etag!==`"sl-${id}-v${result.data.revision}"` ||
          write.ifMatch!==`"sl-${id}-v${result.data.revision-1}"` || !rulesMatch(result.data.rules,body.data.rules)) throw invalid();
      return {...result.data,etag};
    },
    async evaluateLinkRules(id:string,values:RulesInput & {context:RuleContext},ifMatch:string) {
      const body=simulationInput.safeParse(values);
      input(body.success);
      // This POST has no durable effect; a token refresh can safely replay it.
      const {data}=await send({method:'POST',path:itemPath(id)+'/rules/evaluate',key:crypto.randomUUID(),
        ifMatch,body:body.data});
      const result=simulationResult.safeParse(data);
      if (!result.success || result.data.index!==evaluateRules(body.data.rules,body.data.context) ||
          (result.data.index!==null && result.data.destinationUrl!==new URL(body.data.rules[result.data.index]!.destinationUrl).href)) {
        throw invalid();
      }
      return result.data;
    },
    async listDomains(filters:ListLinkVersions={}) {
      const {data}=await send({resource:'domains',method:'GET',path:pagePath(filters)});
      const result=domainPage.safeParse(data);
      if (!result.success || !validPage(result.data,filters,'domains.')) throw invalid();
      return result.data;
    },
    async listLinkAliases(id:string,filters:ListLinkVersions={}) {
      const {data,etag}=await send({method:'GET',path:itemPath(id)+'/aliases'+pagePath(filters)});
      const result=aliasPage.safeParse(data);
      if (!result.success || result.data.linkId!==id || etag!==`"sl-${id}-v${result.data.revision}"` ||
          !validPage(result.data,filters,'aliases.'+id+'.') || result.data.items.some(item=>item.deletedAt!==null)) throw invalid();
      return {...result.data,etag};
    },
    createLinkAlias:(id:string,values:CreateAlias,write:Write)=>aliasChange(id,'POST',write,undefined,values),
    updateLinkAlias:(id:string,aliasId:string,values:UpdateAlias,write:Write)=>aliasChange(id,'PATCH',write,aliasId,values),
    deleteLinkAlias:(id:string,aliasId:string,write:Write)=>aliasChange(id,'DELETE',write,aliasId),
    async getFolder(id:string) {
      const {data,etag}=await send({resource:'folders',method:'GET',path:itemPath(id)});
      const result=folder.safeParse(data);
      if (!result.success || result.data.id!==id || result.data.parentId===id || !etag || !strongTag.test(etag)) throw invalid();
      return {...result.data,etag};
    },
    async getTag(id:string) {
      const {data,etag}=await send({resource:'tags',method:'GET',path:itemPath(id)});
      const result=tag.safeParse(data);
      if (!result.success || result.data.id!==id || !etag || !strongTag.test(etag)) throw invalid();
      return {...result.data,etag};
    },
    async updateFolder(id:string,values:UpdateFolder,write:Write) {
      const body=updateFolderInput.safeParse(values);
      input(body.success && body.data.parentId!==id);
      return changeClassification('folders',id,write,body.data);
    },
    async updateTag(id:string,values:UpdateTag,write:Write) {
      const body=updateTagInput.safeParse(values);
      input(body.success);
      return changeClassification('tags',id,write,body.data);
    },
    deleteFolder:(id:string,write:Write)=>changeClassification('folders',id,write),
    deleteTag:(id:string,write:Write)=>changeClassification('tags',id,write),
    async createFolder(values: CreateFolder, idempotencyKey: string) {
      const body = createFolderInput.safeParse(values);
      input(body.success);
      const { data } = await send({ resource: 'folders', method: 'POST', path: '', key: idempotencyKey, body: body.data });
      const result = folder.safeParse(data);
      if (!result.success || result.data.name !== body.data.name.trim().normalize('NFC') ||
          result.data.parentId !== (body.data.parentId ?? null) || result.data.id === result.data.parentId) throw invalid();
      return result.data;
    },
    async createTag(values: CreateTag, idempotencyKey: string) {
      const body = createTagInput.safeParse(values);
      input(body.success);
      const { data } = await send({ resource: 'tags', method: 'POST', path: '', key: idempotencyKey, body: body.data });
      const result = tag.safeParse(data);
      if (!result.success || result.data.name !== body.data.name.trim().normalize('NFC') ||
          result.data.color !== (body.data.color?.toUpperCase() ?? null)) throw invalid();
      return result.data;
    },
    async listFolders(filters:ListLinkVersions={}) {
      return folderPage.parse(await classifications('folders',filters));
    },
    async listTags(filters:ListLinkVersions={}) {
      return tagPage.parse(await classifications('tags',filters));
    },
    async listLinkVersions(id: string, filters: ListLinkVersions = {}): Promise<LinkVersionPage> {
      const path = itemPath(id) + '/versions';
      const query = historyQuery.safeParse({ ...filters,
        limit: filters.limit === undefined ? undefined : String(filters.limit) });
      input(query.success);
      const params = new URLSearchParams();
      if (query.data.limit) params.set('limit', query.data.limit);
      if (query.data.cursor) params.set('cursor', query.data.cursor);
      const { data } = await send({ method: 'GET', path: path + (params.size ? '?' + params : '') });
      const result = historyPage.safeParse(data);
      if (!result.success) throw invalid();
      const { items, nextCursor } = result.data;
      if (items.length > Number(query.data.limit ?? 50) ||
          items.some((item, index) => index > 0 && item.version >= items[index - 1]!.version) ||
          (nextCursor !== null && (!items.length || nextCursor === query.data.cursor ||
            !historyQuery.shape.cursor.safeParse(nextCursor).success))) throw invalid();
      return result.data;
    },
    async getLinkVersion(id: string, version: number): Promise<LinkVersion> {
      input(versionSummary.shape.version.safeParse(version).success);
      const path = itemPath(id) + '/versions/' + version;
      const { data } = await send({ method: 'GET', path });
      const result = historyDetail.safeParse(data);
      if (!result.success || result.data.version !== version || !webUrl(result.data.snapshot.destinationUrl)) {
        throw invalid();
      }
      return { linkId: id, ...result.data };
    },
    async listLinks(filters: ListLinks = {}): Promise<LinkPage> {
      input(filters.favorite === undefined || typeof filters.favorite === 'boolean');
      const query = listInput.safeParse({ ...filters,
        favorite: filters.favorite?.toString(),
        limit: filters.limit === undefined ? undefined : String(filters.limit) });
      input(query.success);
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query.data)) {
        if (value !== undefined) params.set(key, value);
      }
      const { data } = await send({ method: 'GET', path: params.size ? '?' + params : '' });
      const result = linkPage.safeParse(data);
      if (!result.success || result.data.items.some(item => !safeLink(item) || !strongTag.test(item.etag))) throw invalid();
      return result.data;
    },
    async getLink(id: string) {
      return single({ method: 'GET', path: itemPath(id) }, id);
    },
    async getLinkAnalytics(id:string, slug:string, period:{from:string;through:string}) {
      const query=analyticsPeriod.safeParse(period);
      input(query.success && analyticsReport.shape.link.unwrap().safeParse({id,slug}).success);
      const {from,through}=query.data;
      const start=Date.parse(from);
      const days=(Date.parse(through)-start)/86_400_000+1;
      input(start>=9*3_600_000 && days>=1 && days<=366 &&
        through<=new Date(Date.now()+9*3_600_000).toISOString().slice(0,10));
      const path=itemPath(id)+'/analytics?'+new URLSearchParams({from,through});
      const {data}=await send({method:'GET',path});
      const result=analyticsReport.safeParse(data);
      if (!result.success || result.data.link?.id!==id || result.data.link.slug!==slug ||
          result.data.hourly!==null || result.data.dimension!==null || result.data.daily.length!==days ||
          result.data.daily.some((row,i)=>Date.parse(row.date)!==start+i*86_400_000 || !consistentDay(row)) ||
          !Number.isSafeInteger(result.data.daily.reduce((sum,row)=>sum+(row.clicks ?? 0),0))) throw invalid();
      return result.data;
    },
    async createLink(values: CreateLink, idempotencyKey: string) {
      const body = createInput.safeParse(values);
      input(body.success && webUrl(body.data.destinationUrl));
      const result = await single({ method: 'POST', path: '', key: idempotencyKey, body: body.data });
      if ((body.data.password !== undefined) !== (result.passwordProtected === true)) throw invalid();
      if (JSON.stringify(result.usageLimit) !== JSON.stringify(body.data.usageLimit)) throw invalid();
      return result;
    },
    async updateLink(id: string, values: UpdateLink, write: Write) {
      const body = updateInput.safeParse(values);
      input(body.success && Object.values(body.data).some(value => value !== undefined) &&
        (body.data.destinationUrl === undefined || webUrl(body.data.destinationUrl)));
      return change('PATCH', id, write, body.data);
    },
    async replaceLinkTags(id:string, tagIds:string[], write:Write) {
      const body=replaceTagsInput.safeParse({tagIds});
      input(body.success);
      return change('PUT',id,write,body.data);
    },
    deleteLink: (id: string, write: Write) => change('DELETE', id, write),
    restoreLinkVersion(id:string, version:number, write:Write) {
      input(versionSummary.shape.version.safeParse(version).success);
      return change('POST',id,write,undefined,version);
    },
    async duplicateLink(id:string, write:Write) {
      const result=await single({method:'POST',path:itemPath(id)+'/duplicate',key:write?.idempotencyKey,ifMatch:write?.ifMatch});
      if (result.id===id || result.revision!==1 || result.status!=='active') throw invalid();
      return result;
    },
    restoreLink: (id: string, write: Write) => change('POST', id, write),
  };
}
