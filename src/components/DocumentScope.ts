import { createContext, useContext } from 'react';

export const DocumentScope = createContext<Document | null>(null);

export function useDocumentScope() {
  return useContext(DocumentScope) ?? document;
}
