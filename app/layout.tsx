import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'VIDA Trade Terminal — Local Test Environment',
  description: 'Spot-Long / Perpetual-Short Funding Strategy Execution & Reconciliation Terminal',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#070b12] text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
