import type { ReactNode } from 'react';

import type { RootStore } from './RootStore.ts';
import { rootStore } from './RootStore.ts';
import { StoreContext } from './useStore.ts';

export default function StoreProvider({
  children,
  store = rootStore,
}: {
  children: ReactNode;
  /** Overridable so a test can mount a screen against its own fixtures. */
  store?: RootStore;
}) {
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}
