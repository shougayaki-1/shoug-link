// "l" is the link row in all three readers (history, management and redirect).
// Ordering is part of the representation. JSON booleans must not become 0/1.
export const RULES_JSON = `(SELECT json_group_array(json_object(
  'id',id,'name',name,'enabled',json(CASE WHEN enabled=1 THEN 'true' ELSE 'false' END),
  'conditions',json(conditions_json),'destinationUrl',destination_url))
  FROM (SELECT id,name,enabled,conditions_json,destination_url FROM redirect_rules
        WHERE link_id=l.id ORDER BY priority))`;

export type RuleWrite = {json:string; created:string; hosts:string};
// The redirect worker rejects even disabled rules on a restricted link.
export const NO_REDIRECT_RULES = 'NOT EXISTS(SELECT 1 FROM redirect_rules WHERE link_id=l.id)';
export const NO_RULE_LOOPS=`NOT EXISTS(SELECT 1 FROM domains
  WHERE hostname IN (SELECT value FROM json_each(?)))`;
