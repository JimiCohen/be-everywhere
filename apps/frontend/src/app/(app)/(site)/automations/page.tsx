export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { Automations } from '@gitroom/frontend/components/automations/automations';
import { automationsEnabled } from '@gitroom/helpers/utils/automations.enabled';
import { redirect } from 'next/navigation';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';
export const metadata: Metadata = {
  title: `${BRAND.name} Automations`,
  description: '',
};
export default async function Index() {
  // hidden from the menu while automations are off or only the webhooks are
  // answered
  if (!automationsEnabled()) {
    return redirect('/launches');
  }
  return <Automations />;
}
