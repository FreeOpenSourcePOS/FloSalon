import Sidebar from '@/components/layout/Sidebar';
import StatusBar from '@/components/layout/StatusBar';
import ConnectPairingPrompt from '@/components/settings/ConnectPairingPrompt';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-screen">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <main className="min-h-0 flex-1 overflow-auto p-6">{children}</main>
        <StatusBar />
      </div>
      <ConnectPairingPrompt />
    </div>
  );
}
