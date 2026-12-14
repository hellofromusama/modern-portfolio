'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import Footer from './Footer';
import dynamic from 'next/dynamic';
import FundMeWidget from './FundMeWidget';

// Loaded only when the owner switches the assistant on (NEXT_PUBLIC_AGENT_ENABLED=true).
// The env var is inlined at build time, so a disabled build ships none of this code.
const AgentChat =
  process.env.NEXT_PUBLIC_AGENT_ENABLED === 'true'
    ? dynamic(() => import('./AgentChat'), { ssr: false })
    : null;

export default function ConditionalFooter() {
  const pathname = usePathname();
  const [inSpace, setInSpace] = useState(false);

  useEffect(() => {
    setInSpace(document.cookie.split('; ').some((c) => c === 'space-mode=on'));
  }, []);

  // Don't show footer and widget on fund-kashmir pages
  if (pathname?.startsWith('/fund-kashmir')) {
    return null;
  }

  // Hide the classic footer + fixed fund-me widget inside the space experience (the
  // /space route, or any route with the space-mode cookie) so the widget never floats
  // over the 3D canvas and the footer height doesn't inflate the dive's scroll driver.
  if (pathname === '/space' || inSpace) {
    return null;
  }

  return (
    <>
      <Footer />
      <FundMeWidget />
      {AgentChat && <AgentChat />}
    </>
  );
}
