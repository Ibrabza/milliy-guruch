import { createContext, useContext } from 'react';

import type { RootStore } from './RootStore.ts';
import { rootStore } from './RootStore.ts';

/**
 * Defaults to the singleton, so a component rendered outside the provider — in
 * a test, say — still finds a working store rather than throwing.
 */
export const StoreContext = createContext<RootStore>(rootStore);

export function useStore(): RootStore {
  return useContext(StoreContext);
}
