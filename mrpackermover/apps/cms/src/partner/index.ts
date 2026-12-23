import type { CollectionConfig, Endpoint, Field } from 'payload';
import { accountEndpoints } from './api/account.js';
import { commerceEndpoints } from './api/commerce.js';
import { leadEndpoints } from './api/leads.js';
import { careEndpoints } from './api/care.js';
import { moreEndpoints } from './api/more.js';
import { LeadAllocations } from './collections/LeadAllocations.js';
import { LeadPackages } from './collections/LeadPackages.js';
import {
  PartnerComplaints,
  PartnerFeedback,
  PartnerLeadRequests,
  PartnerReferrals,
} from './collections/PartnerCare.js';
import { PartnerFiles } from './collections/PartnerFiles.js';
import { Partners } from './collections/Partners.js';
import { PartnerSubscriptions } from './collections/PartnerSubscriptions.js';
import {
  PartnerDevices,
  PartnerLedger,
  PartnerNotifications,
  PartnerTickets,
} from './collections/PartnerSupport.js';
import { PartnerMarketplace } from './PartnerMarketplace.js';

/**
 * The partner marketplace: everything for selling our spare leads to verified packers and
 * movers through the partner app. Design: docs/partner-marketplace-plan.md. App API guide:
 * docs/partner-api.md. Kept in its own folder so the website and CRM code are untouched.
 */
/**
 * Staff pick existing records in partner forms. A "+" beside a picker made a new partner,
 * city or lead from inside an order or ticket - never what anyone wanted - so it is off on
 * every relationship and upload field here.
 */
function pickOnly(collection: CollectionConfig): CollectionConfig {
  const walk = (fields: Field[]) => {
    for (const f of fields) {
      if (f.type === 'relationship' || f.type === 'upload') {
        f.admin = { allowCreate: false, ...f.admin };
      }
      if ('fields' in f) walk(f.fields);
      if (f.type === 'tabs') for (const t of f.tabs) walk(t.fields);
    }
  };
  walk(collection.fields);
  return collection;
}

export const partnerCollections = [
  Partners,
  PartnerFiles,
  LeadPackages,
  PartnerSubscriptions,
  LeadAllocations,
  PartnerTickets,
  PartnerComplaints,
  PartnerFeedback,
  PartnerReferrals,
  PartnerLeadRequests,
  PartnerNotifications,
  PartnerDevices,
  PartnerLedger,
].map(pickOnly);

export const partnerGlobals = [PartnerMarketplace];

export const partnerEndpoints: Endpoint[] = [
  ...accountEndpoints,
  ...commerceEndpoints,
  ...leadEndpoints,
  ...moreEndpoints,
  ...careEndpoints,
];
