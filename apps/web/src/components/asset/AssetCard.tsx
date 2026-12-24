import { Link } from 'react-router-dom';
import type { AssetListItem } from '@vaultkit/shared';
import { Badge } from '../ui';
import { Thumb } from './Thumb';
import { bytes } from '../../lib/format';

export function AssetCard({ asset, selected, onToggle }: { asset: AssetListItem; selected?: boolean; onToggle?: (id: string) => void }) {
  return (
    <div className={`asset-card ${selected ? 'selected' : ''}`}>
      {onToggle ? (
        <input className="asset-select" type="checkbox" checked={Boolean(selected)} onChange={() => onToggle(asset.id)} aria-label={`Select ${asset.name}`} />
      ) : null}
      <Link to={`/assets/${asset.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>
        <Thumb blurHash={asset.blur_hash} src={asset.previews.md ?? asset.previews.sm} alt={asset.name} fileType={asset.file_type} extension={asset.extension} />
        <div className="asset-info">
          <div className="truncate" style={{ fontWeight: 500, fontSize: 12 }} title={asset.name}>
            {asset.name}
          </div>
          <div className="row-between">
            <span className="t-mono-sm">
              {bytes(asset.size_bytes)} · v{asset.version_number}
            </span>
            {asset.status !== 'ready' ? <Badge status={asset.status} /> : <Badge status={asset.approval_status} />}
          </div>
        </div>
      </Link>
    </div>
  );
}
