import { Maximize, Minus, Plus } from 'lucide';
import { t } from './lib.ts';
import { IconButton } from './ui.tsx';

/** The buttons in the corner of the map, for people without a mouse wheel. */
export const MapSize = ({ zoom, fit }: { zoom: (by: number) => void; fit: () => void }) => (
  <div class="map-size">
    <IconButton i={Plus} label={t('Larger')} onClick={() => zoom(1.25)} />
    <IconButton i={Minus} label={t('Smaller')} onClick={() => zoom(1 / 1.25)} />
    <IconButton i={Maximize} label={t('Whole map')} onClick={fit} />
  </div>
);
