import { createContext, useContext } from 'react';

const SheetContext = createContext<{ close: () => void }>({ close: () => {} });

export const SheetProvider = SheetContext.Provider;
/** Lets a row's detail leave the sheet, e.g. when it opens something full-screen. */
export const useCloseSheet = (): (() => void) => useContext(SheetContext).close;
