import { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { NOT_FOUND_TITLE } from '@gitroom/frontend/components/postonce/landing/not-found.page';

// Any address no other route answers ends here and gets the 404 page of
// (app)/not-found.tsx with a real 404 status (D-152). Without this route Next
// shows its bare default page, because the app has three root layouts and so
// no single place for a not-found file.
export const metadata: Metadata = {
  title: NOT_FOUND_TITLE,
};

export default function UnknownAddress() {
  notFound();
}
