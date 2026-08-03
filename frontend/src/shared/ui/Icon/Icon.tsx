import type { IconType } from 'react-icons';

interface IIcon {
  /** A Lucide icon from `react-icons/lu`. */
  glyph: IconType;
  size?: number;
  /**
   * Lucide ships at stroke-width 2; the Industry system draws its icons as
   * thin-stroke line work, so 1.5 is the default here and 2 is reserved for the
   * small `+` glyphs on buttons, which vanish otherwise.
   */
  strokeWidth?: number;
}

export default function Icon({ glyph: Glyph, size = 18, strokeWidth = 1.5 }: IIcon) {
  return <Glyph size={size} strokeWidth={strokeWidth} aria-hidden focusable={false} />;
}
