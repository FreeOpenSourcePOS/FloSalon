import Sidebar from '@/components/layout/Sidebar';
import ConnectPairingPrompt from '@/components/settings/ConnectPairingPrompt';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <main className="flex-1 min-w-0 overflow-x-auto p-6">{children}</main>
      <ConnectPairingPrompt />
    </div>
  );
}
