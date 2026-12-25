import { Metadata } from 'next';
import {
  NOT_FOUND_TITLE,
  NotFoundPage,
} from '@gitroom/frontend/components/postonce/landing/not-found.page';

// The 404 page of everything under this layout (D-152): an address nothing
// answers, and a page that calls notFound(), such as privacy and terms while
// they are off.
export const metadata: Metadata = {
  title: NOT_FOUND_TITLE,
};

export default function NotFound() {
  return <NotFoundPage />;
}
