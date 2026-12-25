import { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export const metadata: Metadata = {
  title: `${BRAND.name} - Agent`,
  description: '',
};

export default async function Page() {
  return redirect('/agents/new');
}
