export const dynamic = 'force-dynamic';
import { FailureCentreComponent } from '@gitroom/frontend/components/postonce/failures/failure-centre.component';
import { Metadata } from 'next';
import { BRAND } from '@gitroom/nestjs-libraries/postonce/branding/branding';

export const metadata: Metadata = {
  title: `${BRAND.name} Failure centre`,
  description: '',
};

export default async function Page() {
  return (
    <div className="bg-newBgColorInner flex-1 flex-col flex p-[20px] gap-[12px]">
      <FailureCentreComponent />
    </div>
  );
}
