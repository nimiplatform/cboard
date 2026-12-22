import React, { useEffect, useRef, useState } from 'react';
import { connect } from 'react-redux';
import Button from '@material-ui/core/Button';
import Chip from '@material-ui/core/Chip';
import CircularProgress from '@material-ui/core/CircularProgress';
import Dialog from '@material-ui/core/Dialog';
import DialogActions from '@material-ui/core/DialogActions';
import DialogContent from '@material-ui/core/DialogContent';
import DialogTitle from '@material-ui/core/DialogTitle';
import Divider from '@material-ui/core/Divider';
import FormControlLabel from '@material-ui/core/FormControlLabel';
import IconButton from '@material-ui/core/IconButton';
import List from '@material-ui/core/List';
import ListItem from '@material-ui/core/ListItem';
import ListItemSecondaryAction from '@material-ui/core/ListItemSecondaryAction';
import ListItemText from '@material-ui/core/ListItemText';
import Paper from '@material-ui/core/Paper';
import Switch from '@material-ui/core/Switch';
import Tab from '@material-ui/core/Tab';
import Tabs from '@material-ui/core/Tabs';
import TextField from '@material-ui/core/TextField';
import Typography from '@material-ui/core/Typography';
import AutoAwesomeIcon from '@material-ui/icons/Flare';
import BrushIcon from '@material-ui/icons/Brush';
import CloudDownloadIcon from '@material-ui/icons/CloudDownload';
import CloudUploadIcon from '@material-ui/icons/CloudUpload';
import DeleteIcon from '@material-ui/icons/Delete';
import StopIcon from '@material-ui/icons/Stop';
import VolumeUpIcon from '@material-ui/icons/VolumeUp';
import CloseIcon from '@material-ui/icons/Close';

import history from '../../history';
import { DEFAULT_BOARDS, deepCopy } from '../../helpers';
import { createBoard, switchBoard } from '../../components/Board/Board.actions';
import { NIMI_REPLACE_BOARDS } from '../../components/Board/Board.constants';
import { addBoardCommunicator } from '../../components/Communicator/Communicator.actions';
import { showNotification } from '../../components/Notifications/Notifications.actions';
import { speak } from '../../providers/SpeechProvider/SpeechProvider.actions';
import {
  generateCaregiverBoard,
  type GeneratedBoardDraft
} from '../ai-composer';
import { generateCustomPictogram } from '../ai-pictogram';
import { synthesizeNimiSpeech } from '../ai-speech';
import {
  getCboardNimiShell,
  requireNimiSlot,
  resolveStableNimiViewKey
} from '../runtime';
import {
  extractCustomBoards,
  readNimiBoardBackup,
  writeNimiBoardBackup
} from '../storage';
import {
  addSavedPhrase,
  captureGuestBoardsSnapshot,
  closeNimiStudio,
  getNimiSessionState,
  removeSavedPhrase,
  setNimiStudioTab,
  setPreferNimiSpeech,
  subscribeNimiSessionState,
  updateNimiSessionState,
  type NimiStudioTab
} from '../session-store';

const SCENARIO_PRESETS = [
  'Morning Routine',
  'Doctor Visit',
  'School Classroom',
  'Mealtime & Snacks',
  'Sensory Break & Calm Down',
  'Playground & Friends'
];

function formatAssetUrl(src: string): string {
  if (!src) return '';
  return src.startsWith('/') ? `.${src}` : src;
}

interface NimiStudioDialogProps {
  readonly dispatch: (action: unknown) => unknown;
  readonly boards: Record<string, unknown>[];
  readonly activeBoardId: string | null;
  readonly language: string;
}

export const NimiStudioDialogComponent: React.FC<NimiStudioDialogProps> = ({
  dispatch,
  boards,
  activeBoardId,
  language
}) => {
  const [sessionState, setSessionState] = useState(getNimiSessionState);
  const [scenario, setScenario] = useState('');
  const [audience, setAudience] = useState('');
  const [tileCount, setTileCount] = useState(12);
  const [isBuilding, setIsBuilding] = useState(false);
  const [builderError, setBuilderError] = useState('');
  const [draftBoard, setDraftBoard] = useState<GeneratedBoardDraft | null>(
    null
  );
  const [generatingTileId, setGeneratingTileId] = useState<string | null>(null);
  const [newPhrase, setNewPhrase] = useState('');
  const [testingVoice, setTestingVoice] = useState(false);
  const [voiceTestStatus, setVoiceTestStatus] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);

  const buildAbortRef = useRef<AbortController | null>(null);
  const pictoAbortRef = useRef<AbortController | null>(null);
  const voiceAbortRef = useRef<AbortController | null>(null);
  const prevViewKeyRef = useRef<string | null>(sessionState.viewKey);

  useEffect(() => {
    return subscribeNimiSessionState(() => {
      const next = getNimiSessionState();
      const prevViewKey = prevViewKeyRef.current;
      if (prevViewKey && next.viewKey !== prevViewKey) {
        buildAbortRef.current?.abort();
        pictoAbortRef.current?.abort();
        voiceAbortRef.current?.abort();
        setIsBuilding(false);
        setGeneratingTileId(null);
        setTestingVoice(false);
        setVoiceTestStatus('');
        setBuilderError('');
      }
      prevViewKeyRef.current = next.viewKey;
      setSessionState(next);
    });
  }, []);

  useEffect(() => {
    return () => {
      buildAbortRef.current?.abort();
      pictoAbortRef.current?.abort();
      voiceAbortRef.current?.abort();
    };
  }, []);

  const customBoardCount = extractCustomBoards(boards).length;

  const handleGenerateBoard = async () => {
    if (!scenario.trim()) return;
    buildAbortRef.current?.abort();
    const controller = new AbortController();
    buildAbortRef.current = controller;

    setIsBuilding(true);
    setBuilderError('');
    setDraftBoard(null);

    const result = await generateCaregiverBoard({
      scenario,
      audience,
      tileCount,
      language,
      signal: controller.signal
    });

    setIsBuilding(false);

    if (result.status === 'completed') {
      setDraftBoard(result.board);
    } else if (result.status === 'connection-required') {
      setBuilderError('');
    } else if (result.status === 'error') {
      setBuilderError(result.message);
    }
  };

  const handleGenerateTilePictogram = async (tileId: string) => {
    if (!draftBoard) return;
    const tile = draftBoard.tiles.find((t) => t.id === tileId);
    if (!tile) return;

    pictoAbortRef.current?.abort();
    const controller = new AbortController();
    pictoAbortRef.current = controller;

    setGeneratingTileId(tileId);
    setBuilderError('');

    const result = await generateCustomPictogram({
      label: tile.label,
      description: tile.symbolHint || tile.label,
      signal: controller.signal
    });

    setGeneratingTileId(null);

    if (result.status === 'completed') {
      setDraftBoard((prev) =>
        prev
          ? {
              ...prev,
              tiles: prev.tiles.map((t) =>
                t.id === tileId ? { ...t, image: result.dataUrl } : t
              )
            }
          : prev
      );
    } else if (result.status === 'error') {
      setBuilderError(result.message);
    }
  };

  const handleSaveGeneratedBoard = () => {
    if (!draftBoard) return;
    const boardPayload = {
      id: draftBoard.id,
      name: draftBoard.name,
      description: draftBoard.description,
      author: draftBoard.author,
      isPublic: false,
      hidden: false,
      tiles: draftBoard.tiles.map((tile) => ({
        id: tile.id,
        label: tile.label,
        vocalization: tile.vocalization,
        image: tile.image,
        backgroundColor: tile.backgroundColor
      }))
    };

    dispatch(createBoard(boardPayload));
    dispatch(addBoardCommunicator(boardPayload.id));
    dispatch(switchBoard(boardPayload.id));
    history.replace(`/board/${boardPayload.id}`);
    updateNimiSessionState({
      syncState: sessionState.connected ? 'connected-unsynced' : 'guest-local'
    });
    dispatch(showNotification(`Created AAC board "${draftBoard.name}".`));
    setDraftBoard(null);
    closeNimiStudio();
  };

  const handleTestNeuralVoice = async () => {
    voiceAbortRef.current?.abort();
    const controller = new AbortController();
    voiceAbortRef.current = controller;
    setTestingVoice(true);
    setVoiceTestStatus('');

    const sampleText = language.toLowerCase().startsWith('zh')
      ? '你好，这是 Nimi 神经语音测试，沟通更自然。'
      : 'Hello! This is your Nimi neural voice ready for communication.';

    const result = await synthesizeNimiSpeech({
      text: sampleText,
      language,
      interactive: true,
      signal: controller.signal
    });

    setTestingVoice(false);

    if (result.status === 'completed') {
      const copy = new Uint8Array(result.bytes.byteLength);
      copy.set(result.bytes);
      const blob = new Blob([copy], { type: result.mimeType });
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      void audio.play().catch(() => undefined);
      setVoiceTestStatus('Played Nimi neural voice successfully.');
    } else if (result.status === 'connection-required') {
      // Nimi Center drawer handles connection/slot guidance cleanly; no redundant alert.
      setVoiceTestStatus('');
    } else if (result.status === 'error') {
      setVoiceTestStatus(result.message);
    }
  };

  const handleSaveToNimiPc = async () => {
    const guard = await requireNimiSlot({
      feature: 'Nimi PC Board Sync',
      action: 'storage'
    });
    if (!guard.ok) {
      return;
    }

    const resolvedViewKey = resolveStableNimiViewKey(
      getCboardNimiShell(),
      guard.scope
    );

    setSyncBusy(true);
    updateNimiSessionState({ syncState: 'syncing', syncError: null });
    try {
      const confirmation = await writeNimiBoardBackup(
        guard.scope.client.storage,
        {
          boards,
          activeBoardId,
          savedPhrases: sessionState.savedPhrases,
          preferences: {
            preferNimiSpeech: sessionState.preferNimiSpeech,
            sentenceTone: sessionState.sentenceTone
          }
        }
      );
      if (guard.scope.signal.aborted) {
        return;
      }
      updateNimiSessionState({
        connected: true,
        viewKey: resolvedViewKey,
        syncState: 'synced',
        lastConfirmedSyncAt: confirmation.updatedAt,
        syncError: null
      });
      dispatch(
        showNotification(
          `Saved ${confirmation.customBoardCount} custom board(s) and ${confirmation.savedPhraseCount} phrase(s) to Nimi PC.`
        )
      );
    } catch (error) {
      if (guard.scope.signal.aborted) {
        return;
      }
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to save boards to Nimi PC.';
      updateNimiSessionState({ syncState: 'error', syncError: message });
    } finally {
      setSyncBusy(false);
    }
  };

  const handleLoadFromNimiPc = async () => {
    const guard = await requireNimiSlot({
      feature: 'Nimi PC Board Sync',
      action: 'storage'
    });
    if (!guard.ok) {
      return;
    }

    const resolvedViewKey = resolveStableNimiViewKey(
      getCboardNimiShell(),
      guard.scope
    );

    setSyncBusy(true);
    updateNimiSessionState({ syncState: 'syncing', syncError: null });
    try {
      const backup = await readNimiBoardBackup(guard.scope.client.storage);
      if (guard.scope.signal.aborted) {
        return;
      }
      if (!backup) {
        updateNimiSessionState({
          connected: true,
          viewKey: resolvedViewKey,
          syncState: 'connected-unsynced',
          syncError: null
        });
        dispatch(
          showNotification('No saved Cboard backup found in Nimi PC yet.')
        );
        return;
      }

      captureGuestBoardsSnapshot(boards, activeBoardId);
      const defaults = deepCopy([
        ...DEFAULT_BOARDS.advanced,
        ...DEFAULT_BOARDS.picSeePal
      ]) as Record<string, unknown>[];
      const byId = new Map<string, Record<string, unknown>>();
      for (const b of defaults) {
        if (typeof b.id === 'string') byId.set(b.id, b);
      }
      for (const b of backup.customBoards) {
        if (typeof b.id === 'string') byId.set(b.id, b);
      }

      dispatch({
        type: NIMI_REPLACE_BOARDS,
        boards: Array.from(byId.values()),
        activeBoardId: backup.activeBoardId || 'root'
      });

      updateNimiSessionState({
        connected: true,
        viewKey: resolvedViewKey,
        workspaceMode: 'nimi-pc',
        syncState: 'synced',
        lastConfirmedSyncAt: backup.updatedAt,
        savedPhrases: backup.savedPhrases ?? [],
        syncError: null
      });
      dispatch(
        showNotification(
          `Loaded ${backup.customBoards.length} custom board(s) from Nimi PC.`
        )
      );
    } catch (error) {
      if (guard.scope.signal.aborted) {
        return;
      }
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to load boards from Nimi PC.';
      updateNimiSessionState({ syncState: 'error', syncError: message });
    } finally {
      setSyncBusy(false);
    }
  };

  const handleAddPhrase = () => {
    if (!newPhrase.trim()) return;
    addSavedPhrase(newPhrase.trim(), language);
    setNewPhrase('');
  };

  const tabIndex =
    sessionState.studioTab === 'builder'
      ? 0
      : sessionState.studioTab === 'voice'
        ? 1
        : 2;

  const handleTabChange = (_event: unknown, nextIdx: number) => {
    const nextTab: NimiStudioTab =
      nextIdx === 0 ? 'builder' : nextIdx === 1 ? 'voice' : 'sync';
    setNimiStudioTab(nextTab);
  };

  return (
    <Dialog
      open={sessionState.studioOpen}
      onClose={closeNimiStudio}
      maxWidth="md"
      fullWidth
      aria-labelledby="nimi-studio-dialog-title"
    >
      <DialogTitle
        id="nimi-studio-dialog-title"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingBottom: 0
        }}
      >
        <span>Nimi AI Studio &amp; PC Sync</span>
        <IconButton aria-label="Close" onClick={closeNimiStudio} size="small">
          <CloseIcon />
        </IconButton>
      </DialogTitle>

      <Tabs
        value={tabIndex}
        onChange={handleTabChange}
        indicatorColor="primary"
        textColor="primary"
        variant="fullWidth"
      >
        <Tab label="AI Board Builder" />
        <Tab label="Voice & Saved Phrases" />
        <Tab label="Nimi PC Sync" />
      </Tabs>

      <DialogContent dividers style={{ minHeight: 360 }}>
        {tabIndex === 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 8
              }}
            >
              <Typography variant="body2" color="textSecondary">
                Generate a custom AAC communication board for any daily routine,
                automatically matched to offline Mulberry symbols.
              </Typography>
              <nimi-model-pill slot-id="composer"></nimi-model-pill>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {SCENARIO_PRESETS.map((preset) => (
                <Chip
                  key={preset}
                  label={preset}
                  size="small"
                  clickable
                  variant={scenario === preset ? 'default' : 'outlined'}
                  color={scenario === preset ? 'primary' : 'default'}
                  onClick={() => setScenario(preset)}
                />
              ))}
            </div>

            <TextField
              label="Routine or Scenario"
              placeholder="e.g., Morning routine, Dentist visit, School lunch, Sensory break"
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              fullWidth
              variant="outlined"
              size="small"
            />

            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              <TextField
                label="Communicator Notes (optional)"
                placeholder="e.g., 6-year-old child, prefers short simple words"
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                variant="outlined"
                size="small"
                style={{ flex: 1, minWidth: 200 }}
              />
              <TextField
                label="Tile Count"
                type="number"
                inputProps={{ min: 4, max: 20 }}
                value={tileCount}
                onChange={(e) =>
                  setTileCount(
                    Math.max(4, Math.min(20, Number(e.target.value) || 12))
                  )
                }
                variant="outlined"
                size="small"
                style={{ width: 110 }}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {isBuilding ? (
                <Button
                  variant="outlined"
                  color="secondary"
                  startIcon={<StopIcon />}
                  onClick={() => buildAbortRef.current?.abort()}
                >
                  Cancel Generation
                </Button>
              ) : (
                <Button
                  variant="contained"
                  color="primary"
                  startIcon={<AutoAwesomeIcon />}
                  disabled={!scenario.trim()}
                  onClick={handleGenerateBoard}
                  data-testid="nimi-generate-board-btn"
                >
                  Generate AAC Board
                </Button>
              )}
              {isBuilding && <CircularProgress size={20} />}
            </div>

            {builderError && (
              <Typography variant="body2" style={{ color: '#c62828' }}>
                {builderError}
              </Typography>
            )}

            {draftBoard && (
              <Paper
                variant="outlined"
                style={{
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8
                  }}
                >
                  <div>
                    <Typography variant="h6">{draftBoard.name}</Typography>
                    <Typography variant="caption" color="textSecondary">
                      {draftBoard.description} ({draftBoard.tiles.length} tiles)
                    </Typography>
                  </div>
                  <div
                    style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <nimi-model-pill slot-id="pictogram"></nimi-model-pill>
                    <Button
                      variant="contained"
                      color="secondary"
                      onClick={handleSaveGeneratedBoard}
                      data-testid="nimi-save-generated-board-btn"
                    >
                      Add Board &amp; Open
                    </Button>
                  </div>
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns:
                      'repeat(auto-fill, minmax(120px, 1fr))',
                    gap: 8
                  }}
                >
                  {draftBoard.tiles.map((tile) => (
                    <div
                      key={tile.id}
                      style={{
                        backgroundColor: tile.backgroundColor,
                        borderRadius: 8,
                        padding: 8,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 4,
                        border: '1px solid rgba(0,0,0,0.12)'
                      }}
                    >
                      <img
                        src={formatAssetUrl(tile.image)}
                        alt={tile.label}
                        style={{
                          width: 52,
                          height: 52,
                          objectFit: 'contain'
                        }}
                      />
                      <Typography
                        variant="body2"
                        align="center"
                        style={{ fontWeight: 600, color: '#111' }}
                      >
                        {tile.label}
                      </Typography>
                      <Button
                        size="small"
                        startIcon={
                          generatingTileId === tile.id ? (
                            <CircularProgress size={12} />
                          ) : (
                            <BrushIcon fontSize="small" />
                          )
                        }
                        disabled={generatingTileId !== null}
                        onClick={() => handleGenerateTilePictogram(tile.id)}
                        style={{ fontSize: 10, padding: '2px 6px' }}
                      >
                        AI Icon
                      </Button>
                    </div>
                  ))}
                </div>
              </Paper>
            )}
          </div>
        )}

        {tabIndex === 1 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <Paper variant="outlined" style={{ padding: 12 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8
                }}
              >
                <FormControlLabel
                  control={
                    <Switch
                      color="primary"
                      checked={sessionState.preferNimiSpeech}
                      onChange={(e) => setPreferNimiSpeech(e.target.checked)}
                    />
                  }
                  label="Prefer Nimi Neural Voice (auto-falls back to browser Web Speech when unset or offline)"
                />
                <nimi-model-pill slot-id="speech"></nimi-model-pill>
              </div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  marginTop: 8
                }}
              >
                <Button
                  size="small"
                  variant="outlined"
                  color="primary"
                  startIcon={
                    testingVoice ? (
                      <CircularProgress size={14} />
                    ) : (
                      <VolumeUpIcon />
                    )
                  }
                  disabled={testingVoice}
                  onClick={handleTestNeuralVoice}
                >
                  Test Neural Voice
                </Button>
                {voiceTestStatus && (
                  <Typography variant="caption" color="textSecondary">
                    {voiceTestStatus}
                  </Typography>
                )}
              </div>
            </Paper>

            <Divider />

            <Typography variant="subtitle1">Saved Quick Phrases</Typography>
            <div style={{ display: 'flex', gap: 8 }}>
              <TextField
                size="small"
                variant="outlined"
                fullWidth
                label="Add a quick communication phrase"
                value={newPhrase}
                onChange={(e) => setNewPhrase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleAddPhrase();
                }}
              />
              <Button
                variant="contained"
                color="primary"
                onClick={handleAddPhrase}
                disabled={!newPhrase.trim()}
              >
                Save
              </Button>
            </div>

            {sessionState.savedPhrases.length === 0 ? (
              <Typography variant="body2" color="textSecondary">
                No saved phrases yet. Expand a pictogram sequence or add common
                daily phrases above.
              </Typography>
            ) : (
              <List dense>
                {sessionState.savedPhrases.map((phrase) => (
                  <ListItem key={phrase.id} divider>
                    <ListItemText
                      primary={phrase.text}
                      secondary={phrase.language}
                    />
                    <ListItemSecondaryAction>
                      <IconButton
                        edge="end"
                        aria-label="Speak phrase"
                        onClick={() => dispatch(speak(phrase.text) as never)}
                        style={{ marginRight: 4 }}
                      >
                        <VolumeUpIcon />
                      </IconButton>
                      <IconButton
                        edge="end"
                        aria-label="Delete phrase"
                        onClick={() => removeSavedPhrase(phrase.id)}
                      >
                        <DeleteIcon />
                      </IconButton>
                    </ListItemSecondaryAction>
                  </ListItem>
                ))}
              </List>
            )}
          </div>
        )}

        {tabIndex === 2 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Paper variant="outlined" style={{ padding: 14 }}>
              <Typography variant="body2" color="textSecondary">
                Custom or edited boards: {customBoardCount} · Saved phrases:{' '}
                {sessionState.savedPhrases.length}
              </Typography>
              {sessionState.lastConfirmedSyncAt && (
                <Typography
                  variant="caption"
                  color="textSecondary"
                  display="block"
                  style={{ marginTop: 4 }}
                >
                  Last Nimi PC backup:{' '}
                  {new Date(sessionState.lastConfirmedSyncAt).toLocaleString()}
                </Typography>
              )}
              {sessionState.syncError && (
                <Typography
                  variant="body2"
                  style={{ color: '#c62828', marginTop: 6 }}
                >
                  {sessionState.syncError}
                </Typography>
              )}
            </Paper>

            <Typography variant="body2" color="textSecondary">
              Save or load your custom boards, custom AI pictograms, and saved
              phrases in your personal Nimi PC storage (
              <code>cboard/v1/boards.json</code>). Built-in offline symbols stay
              bundled locally.
            </Typography>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                color="primary"
                startIcon={
                  syncBusy ? (
                    <CircularProgress size={16} color="inherit" />
                  ) : (
                    <CloudUploadIcon />
                  )
                }
                disabled={syncBusy}
                onClick={handleSaveToNimiPc}
                data-testid="nimi-sync-save-btn"
              >
                Save Boards to Nimi PC
              </Button>
              <Button
                variant="outlined"
                color="primary"
                startIcon={<CloudDownloadIcon />}
                disabled={syncBusy}
                onClick={handleLoadFromNimiPc}
                data-testid="nimi-sync-load-btn"
              >
                Load Boards from Nimi PC
              </Button>
            </div>
          </div>
        )}
      </DialogContent>

      <DialogActions>
        <Button onClick={closeNimiStudio}>Close</Button>
      </DialogActions>
    </Dialog>
  );
};

const mapStateToProps = (state: {
  board?: { boards?: Record<string, unknown>[]; activeBoardId?: string | null };
  language?: { lang?: string };
}) => ({
  boards: state?.board?.boards ?? [],
  activeBoardId: state?.board?.activeBoardId ?? null,
  language: state?.language?.lang ?? 'en-US'
});

export const NimiStudioDialog = connect(mapStateToProps)(
  NimiStudioDialogComponent
);

export default NimiStudioDialog;
