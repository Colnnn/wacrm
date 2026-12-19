'use client';

import Image from 'next/image';
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { InboxBrand } from '@/lib/inbox-brand';

const InboxBrandContext = createContext<InboxBrand | null>(null);

export function InboxBrandProvider({
  brand,
  children,
}: {
  brand: InboxBrand | null;
  children: ReactNode;
}) {
  return (
    <InboxBrandContext.Provider value={brand}>
      {children}
    </InboxBrandContext.Provider>
  );
}

export function useInboxBrand() {
  return useContext(InboxBrandContext);
}

function BrandMark({
  brand,
  children,
}: {
  brand: InboxBrand;
  children: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  if (!brand.logoUrl || failed) return children;
  return (
    <Image
      alt=""
      src={brand.logoUrl}
      width={36}
      height={36}
      className="size-9 shrink-0 rounded-lg object-contain"
      unoptimized
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}

export function InboxIdentity({
  children,
  sidebarTitle,
}: {
  children: ReactNode;
  sidebarTitle?: string;
}) {
  const brand = useInboxBrand();
  if (!brand && !sidebarTitle) return children;
  return (
    <span
      className={
        sidebarTitle
          ? 'flex min-w-0 items-center gap-2 text-sm'
          : 'mb-2 flex items-center justify-center gap-2 text-lg [&>span:first-child]:mb-0'
      }
    >
      {brand ? <BrandMark brand={brand}>{children}</BrandMark> : children}
      <span className="text-foreground line-clamp-2 font-semibold break-words">
        {brand?.name ?? sidebarTitle}
      </span>
    </span>
  );
}
