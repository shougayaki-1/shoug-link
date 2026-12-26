-- Current alias lists and each complete settings snapshot read by link, excluding tombstones.
CREATE INDEX live_aliases_per_link ON public_urls(link_id,id) WHERE is_primary=0 AND deleted_at IS NULL;
