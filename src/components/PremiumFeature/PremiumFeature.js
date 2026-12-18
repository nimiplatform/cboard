import React from 'react';

// Cboard subscription paywall is removed in Nimi; all local AAC features and
// Nimi-powered AI capabilities are directly accessible.
function PremiumFeature({ children }) {
  return <>{children}</>;
}

export default PremiumFeature;
