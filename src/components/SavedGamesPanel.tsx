import { useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatSaveRelativeTime,
  type SavedPracticeGame,
} from '../analysis/practiceSaves';

interface SavedGamesPanelProps {
  saves: SavedPracticeGame[];
  activeSaveId: string | null;
  canSaveCurrent: boolean;
  onLoadSave: (save: SavedPracticeGame) => void;
  onSaveAsCopy: (name: string) => void;
  onRenameSave: (id: string, name: string) => void;
  onDeleteSave: (id: string) => void;
}

export function SavedGamesPanel({
  saves,
  activeSaveId,
  canSaveCurrent,
  onLoadSave,
  onSaveAsCopy,
  onRenameSave,
  onDeleteSave,
}: SavedGamesPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [savingAs, setSavingAs] = useState(false);
  const [saveAsName, setSaveAsName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const submitSaveAs = (e: React.FormEvent) => {
    e.preventDefault();
    onSaveAsCopy(saveAsName.trim());
    setSaveAsName('');
    setSavingAs(false);
    setExpanded(true);
  };

  const startRename = (save: SavedPracticeGame, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingId(save.id);
    setEditName(save.name);
  };

  const commitRename = (id: string) => {
    const trimmed = editName.trim();
    if (trimmed) {
      onRenameSave(id, trimmed);
    }
    setEditingId(null);
    setEditName('');
  };

  return (
    <div className="saved-games-panel">
      <div className="saved-games-header">
        <button
          type="button"
          className="saved-games-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          <span className="saved-games-toggle-left">
            <Bookmark size={14} />
            <span>Saved Games ({saves.length})</span>
          </span>
          {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>

        {canSaveCurrent && !savingAs && (
          <button
            type="button"
            className="btn btn-secondary btn-sm saved-games-saveas-btn"
            onClick={() => {
              setSavingAs(true);
              setSaveAsName('');
            }}
            title="Save a separate copy / branch of this position"
          >
            <Plus size={13} />
            <span>Save As</span>
          </button>
        )}
      </div>

      {savingAs && (
        <form className="saved-game-inline-form" onSubmit={submitSaveAs}>
          <input
            type="text"
            className="url-input saved-game-input"
            value={saveAsName}
            onChange={(e) => setSaveAsName(e.target.value)}
            placeholder="Opening or game name (optional)"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setSavingAs(false);
                setSaveAsName('');
              }
            }}
          />
          <button type="submit" className="btn btn-primary btn-sm">
            Save
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setSavingAs(false);
              setSaveAsName('');
            }}
          >
            <X size={14} />
          </button>
        </form>
      )}

      {expanded && (
        <div className="saved-games-list">
          {saves.length === 0 ? (
            <p className="saved-games-empty">
              Games auto-save after your first move, or click Save As to bookmark an opening.
            </p>
          ) : (
            saves.map((save) => {
              const isActive = save.id === activeSaveId;
              const isEditing = editingId === save.id;
              const plyCount = Math.max(0, save.plies.length - 1);
              const fullMoves = Math.ceil(plyCount / 2);

              return (
                <div
                  key={save.id}
                  role="button"
                  tabIndex={0}
                  className={`saved-game-item ${isActive ? 'saved-game-active' : ''}`}
                  onClick={() => {
                    if (!isEditing) onLoadSave(save);
                  }}
                  onKeyDown={(e) => {
                    if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      onLoadSave(save);
                    }
                  }}
                >
                  {isEditing ? (
                    <div
                      className="saved-game-edit-row"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        className="url-input saved-game-input"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRename(save.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingId(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => commitRename(save.id)}
                        title="Confirm rename"
                      >
                        <Check size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditingId(null)}
                        title="Cancel rename"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="saved-game-top">
                        <span className="saved-game-name" title={save.name}>
                          {save.name}
                        </span>
                        {isActive && <span className="saved-game-active-pill">Active</span>}
                      </div>

                      <div className="saved-game-bottom">
                        <span className="saved-game-meta">
                          {save.botEnabled ? `vs ${save.botElo}` : 'Both Sides'} •{' '}
                          {fullMoves} {fullMoves === 1 ? 'move' : 'moves'}
                          {save.status ? ` • ${save.status.name}` : ''} •{' '}
                          {formatSaveRelativeTime(save.updatedAt)}
                        </span>

                        <div className="saved-game-actions">
                          <button
                            type="button"
                            className="saved-game-icon-btn"
                            onClick={(e) => startRename(save, e)}
                            title="Rename saved game"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="saved-game-icon-btn saved-game-delete-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              onDeleteSave(save.id);
                            }}
                            title="Delete saved game"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
