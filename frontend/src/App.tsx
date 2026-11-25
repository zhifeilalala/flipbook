import { useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { useServerEvents } from './api/events';
import Rail from './components/Rail';
import { ViewerHost } from './components/Viewer';
import HomePage from './features/home/HomePage';
import LibraryPage from './features/library/LibraryPage';
import RoughCutPage from './features/cut/RoughCutPage';
import ModelsPage from './features/models/ModelsPage';
import SettingsDialog from './features/settings/SettingsDialog';
import ShotWorkspace from './features/shots/ShotWorkspace';

export default function App() {
  const connected = useServerEvents();
  const [settingsOpen, setSettingsOpen] = useState(false);

  return (
    <div className="app">
      <Rail connected={connected} onSettings={() => setSettingsOpen(true)} />
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/projects/:projectId" element={<ShotWorkspace />} />
        <Route path="/projects/:projectId/cut" element={<RoughCutPage />} />
        <Route path="/assets" element={<LibraryPage />} />
        <Route path="/models" element={<ModelsPage />} />
        <Route path="*" element={<HomePage />} />
      </Routes>
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      <ViewerHost />
    </div>
  );
}
