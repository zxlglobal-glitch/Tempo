'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { supabase, photoUrl, feedPhotoUrl, displayName, profileFields, type Profile, type Workout } from '@/lib/supabase';
import { deleteWorkoutAndPhotos } from '@/lib/workout-mutations';
import { effectiveWorkoutDate } from '@/lib/workout-insights';
import { errorMessage, socialError } from '@/lib/social';
import ProfileAvatar from './profile-avatar';
import WorkoutComments from './workout-comments';
import ReportButton from './report-button';
import ConfirmDialog from './confirm-dialog';

export default function WorkoutCard({ workout, userId, detail = false, onDeleted }: {
  workout: Workout; userId?: string; detail?: boolean; onDeleted: (notice: string) => void;
}) {
  const [counts, setCounts] = useState<{ comments: number } | null>(null);
  const [revision, setRevision] = useState(0);
  const [socialMessage, setSocialMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [photoIndex, setPhotoIndex] = useState<number | null>(null);
  const photoTouchStart = useRef<{ x: number; y: number } | null>(null);
  const [reactions, setReactions] = useState<Record<string, number>>({});
  const [ownReaction, setOwnReaction] = useState<string | null>(null);
  const [likeProfiles, setLikeProfiles] = useState<Profile[]>([]);
  const [likesOpen, setLikesOpen] = useState(false);
  const likesRef = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const locked = useRef(false);
  const owner = Boolean(userId && workout.user_id === userId);
  useEffect(() => {
    if (!supabase) return;
    let active = true;
    async function loadExtras() {
      const [reactionRows, saveRow, pinRow] = await Promise.all([
        supabase!.from('workout_reactions').select('user_id, reaction').eq('workout_id', workout.id),
        userId ? supabase!.from('workout_saves').select('workout_id').eq('workout_id', workout.id).eq('user_id', userId).maybeSingle() : Promise.resolve({ data: null, error: null }),
        owner ? supabase!.from('profiles').select('pinned_workout_id').eq('id', userId!).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ]);
      if (!active || reactionRows.error) return;
      const map: Record<string, number> = {};
      let mine: string | null = null;
      for (const row of reactionRows.data ?? []) {
        map[row.reaction] = (map[row.reaction] ?? 0) + 1;
        if (userId && row.user_id === userId) mine = row.reaction;
      }
      setReactions(map); setOwnReaction(mine);
      const likerIds = Array.from(new Set((reactionRows.data ?? []).map(row => row.user_id as string)));
      if (likerIds.length) {
        const { data: people, error: peopleError } = await supabase!.from('profiles').select(profileFields).in('id', likerIds);
        if (active) {
          if (peopleError) setLikeProfiles([]);
          else {
            const byId = new Map((people ?? []).map(person => [person.id, person as Profile]));
            setLikeProfiles(likerIds.map(id => byId.get(id)).filter((person): person is Profile => Boolean(person)));
          }
        }
      } else if (active) {
        setLikeProfiles([]);
        setLikesOpen(false);
      }
      if (!saveRow.error) setSaved(Boolean(saveRow.data));
      if (!pinRow.error) setPinned(pinRow.data?.pinned_workout_id === workout.id);
    }
    void loadExtras();
    return () => { active = false; };
  }, [workout.id, userId, owner, revision]);

  useEffect(() => {
    if (!likesOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !likesRef.current?.contains(event.target)) setLikesOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLikesOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      window.removeEventListener('keydown', onKey);
    };
  }, [likesOpen]);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!supabase) return;
      const comments = await supabase.from('workout_comments').select('*', { count: 'exact', head: true }).eq('workout_id', workout.id);
      if (!active) return;
      if (comments.error || comments.status >= 400 || comments.count === null) {
        setCounts(null);
        setSocialMessage(socialError(comments.error ?? new Error('Счётчик комментариев недоступен.')));
        return;
      }
      setCounts({ comments: comments.count });
      setSocialMessage('');
    }
    void load().catch(error => { if (active) setSocialMessage(errorMessage(error)); });
    return () => { active = false; };
  }, [workout.id, revision]);

  useEffect(() => {
    if (photoIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPhotoIndex(null);
      if (event.key === 'ArrowLeft' && workout.photos.length > 1) setPhotoIndex(index => index === null ? null : (index - 1 + workout.photos.length) % workout.photos.length);
      if (event.key === 'ArrowRight' && workout.photos.length > 1) setPhotoIndex(index => index === null ? null : (index + 1) % workout.photos.length);
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = '';
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [photoIndex, workout.photos.length]);


  async function toggleLike() {
    if (!supabase || !userId || busy) return;
    setBusy(true); setError('');
    try {
      if (ownReaction) {
        const { error } = await supabase.from('workout_reactions').delete().eq('workout_id', workout.id).eq('user_id', userId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('workout_reactions').upsert({ workout_id: workout.id, user_id: userId, reaction: '❤️' }, { onConflict: 'workout_id,user_id' });
        if (error) throw error;
      }
      setRevision(value => value + 1);
    } catch (error) { setError(socialError(error)); }
    finally { setBusy(false); }
  }

  async function toggleSave() {
    if (!supabase || !userId || busy) return;
    setBusy(true);
    try {
      const result = saved
        ? await supabase.from('workout_saves').delete().eq('workout_id', workout.id).eq('user_id', userId)
        : await supabase.from('workout_saves').insert({ workout_id: workout.id, user_id: userId });
      if (result.error && result.error.code !== '23505') throw result.error;
      setSaved(!saved);
    } catch (error) { setError(socialError(error)); }
    finally { setBusy(false); }
  }

  async function togglePin() {
    if (!supabase || !userId || !owner || busy) return;
    setBusy(true);
    try {
      const { error } = await supabase.from('profiles').update({ pinned_workout_id: pinned ? null : workout.id }).eq('id', userId);
      if (error) throw error;
      setPinned(!pinned);
    } catch (error) { setError(socialError(error)); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!supabase || !owner || locked.current) return;
    locked.current = true; setBusy(true); setError('');
    const db = supabase;
    try {
      const notice = await deleteWorkoutAndPhotos({
        deleteRow: async () => {
          const { data, error } = await db.from('workouts').delete().eq('id', workout.id).eq('user_id', userId!).select('photos, videos').single();
          if (error) throw error;
          return [...(data.photos ?? []), ...(data.videos ?? [])] as string[];
        },
        remove: async paths => {
          const { error } = await db.storage.from('photos').remove(paths);
          if (error) throw error;
        },
      });
      onDeleted(notice || 'Тренировка удалена.');
    } catch (error) { setError(errorMessage(error)); }
    finally { locked.current = false; setBusy(false); }
  }

  return <article className={`card workout ${detail ? 'workout-detail' : ''}`}>
    <div className="workout-top">
      <Link className="author" href={`/people/${workout.user_id}`}><ProfileAvatar profile={workout.profiles} /><div>
        <strong>{displayName(workout.profiles)}</strong>
        <small>{workout.profiles ? `@${workout.profiles.username} · ` : ''}{workout.profiles?.city}{workout.profiles?.city ? ' · ' : ''}{new Date(workout.created_at).toLocaleString('ru-RU')}</small>
      </div></Link><span className="pill">{workout.category}</span>
    </div>
    {detail ? <h1>{workout.title}</h1> : <h2><Link href={`/workouts/${workout.id}`}>{workout.title}</Link></h2>}
    {detail&&<p className="workout-actual-day">Дата тренировки: <time dateTime={effectiveWorkoutDate(workout)}>{new Date(effectiveWorkoutDate(workout)+'T12:00:00').toLocaleDateString('ru-RU',{day:'numeric',month:'long',year:'numeric'})}</time></p>}
    <p className="bio">{workout.body}</p>
    {workout.photos.length > 0 && <div className="workout-media-block">
      <div className="gallery">{workout.photos.map((path, index) => <button type="button" className="gallery-item" key={path} onClick={() => setPhotoIndex(index)} aria-label={`Открыть фото ${index + 1} из ${workout.photos.length}`}>
        <img src={feedPhotoUrl(path)} alt={`Фото тренировки «${workout.title}», ${index + 1}`} loading="lazy" decoding="async"
          onError={event => {
            const original = photoUrl(path);
            if (event.currentTarget.src !== original) event.currentTarget.src = original;
          }} />
      </button>)}</div>
      {workout.photos.length > 1 && <span className="media-count-badge">Фото · {workout.photos.length}</span>}
    </div>}
    {workout.videos?.length > 0 && <div className="video-gallery">{workout.videos.map((path, index) => <div className="workout-video-card" key={path}>
      <video className="workout-video" controls preload="metadata" playsInline src={photoUrl(path)} aria-label={`Видео тренировки ${index + 1}`} />
      <span className="video-badge"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 7 8 5-8 5V7Z"/></svg> Видео {workout.videos.length > 1 ? `${index+1}/${workout.videos.length}` : ''}</span>
    </div>)}</div>}
    {photoIndex !== null && workout.photos[photoIndex] && <div className="photo-lightbox" role="dialog" aria-modal="true" aria-label="Просмотр фото" onClick={() => setPhotoIndex(null)}
      onTouchStart={event => { const touch = event.touches[0]; photoTouchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null; }}
      onTouchEnd={event => { const start = photoTouchStart.current; photoTouchStart.current = null; const end = event.changedTouches[0]; if (!start || !end || workout.photos.length < 2) return; const dx = end.clientX - start.x; const dy = end.clientY - start.y; if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy) * 1.2) return; setPhotoIndex(index => index === null ? null : (index + (dx < 0 ? 1 : -1) + workout.photos.length) % workout.photos.length); }}>
      <button type="button" className="photo-lightbox-close" aria-label="Закрыть фото" onClick={() => setPhotoIndex(null)}>×</button>
      {workout.photos.length > 1 && <button type="button" className="photo-lightbox-nav photo-lightbox-prev" aria-label="Предыдущее фото" onClick={event => { event.stopPropagation(); setPhotoIndex(index => index === null ? null : (index - 1 + workout.photos.length) % workout.photos.length); }}>‹</button>}
      <div className="photo-lightbox-content" onClick={event => event.stopPropagation()}>
        <img src={photoUrl(workout.photos[photoIndex])} alt={`Фото тренировки «${workout.title}», ${photoIndex + 1}`} />
        {workout.photos.length > 1 && <span className="photo-lightbox-counter">{photoIndex + 1} / {workout.photos.length}</span>}
      </div>
      {workout.photos.length > 1 && <button type="button" className="photo-lightbox-nav photo-lightbox-next" aria-label="Следующее фото" onClick={event => { event.stopPropagation(); setPhotoIndex(index => index === null ? null : (index + 1) % workout.photos.length); }}>›</button>}
    </div>}
    <footer><span className="duration">◷ {workout.duration} мин</span>
      {!detail && <Link href={`/workouts/${workout.id}`}>Открыть тренировку →</Link>}
    </footer>
    <div className="workout-action-bar">
      <div className="workout-likes-wrap" ref={likesRef}>
        <button type="button" className={`compact-action-button ${ownReaction ? 'active' : ''}`} onClick={() => void toggleLike()} disabled={!userId || busy} aria-pressed={Boolean(ownReaction)} aria-label={ownReaction ? 'Убрать лайк' : 'Поставить лайк'} title={ownReaction ? 'Убрать лайк' : 'Нравится'}>
          <span>{ownReaction ? '❤️' : '♡'}</span>
        </button>
        {likeProfiles.length > 0 && <button type="button" className="workout-likers-trigger" onClick={() => setLikesOpen(value => !value)} aria-expanded={likesOpen} aria-label="Посмотреть, кто поставил лайк">
          <span className="workout-likers-avatars">{likeProfiles.slice(0, 3).map(profile => <span className="workout-liker-avatar" key={profile.id}><ProfileAvatar profile={profile} /></span>)}</span>
          <span className="workout-likers-count">{Object.values(reactions).reduce((sum, value) => sum + value, 0)}</span>
        </button>}
        {likesOpen && likeProfiles.length > 0 && <div className="workout-likers-popover">
          <div className="workout-likers-title">Нравится · {likeProfiles.length}</div>
          <div className="workout-likers-list">
            {likeProfiles.map(profile => <Link key={profile.id} href={`/people/${profile.id}`} className="workout-liker-row" onClick={() => setLikesOpen(false)}>
              <ProfileAvatar profile={profile} />
              <span><strong>{displayName(profile)}</strong><small>@{profile.username}</small></span>
            </Link>)}
          </div>
        </div>}
      </div>
      <Link className="compact-action-button" href={`/workouts/${workout.id}#comments`} aria-label="Комментарии" title="Комментарии">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/></svg><b>{counts?.comments ?? ''}</b>
      </Link>
      {userId && <button
        className={`compact-action-button save-action ${saved ? 'saved' : ''}`}
        type="button"
        aria-pressed={saved}
        aria-label={saved ? 'Убрать из сохранённых' : 'Сохранить тренировку'}
        title={saved ? 'Убрать из сохранённых' : 'Сохранить'}
        onClick={() => void toggleSave()}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z"/></svg>
      </button>}
      <div className="workout-action-spacer" />
      {owner ? <div className="workout-owner-actions"><button className={`quiet-action ${pinned ? 'active' : ''}`} type="button" onClick={() => void togglePin()}>{pinned ? 'Закреплено' : 'Закрепить'}</button><Link className="quiet-action" href={`/workouts/${workout.id}/edit`}>Редактировать</Link><button className="quiet-action danger" disabled={busy} onClick={() => setDeleteOpen(true)}>Удалить</button></div> : <ReportButton userId={userId} targetType="workout" targetId={workout.id}/>} 
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {socialMessage && <p className="social-notice">{socialMessage}</p>}
    {detail && <WorkoutComments workoutId={workout.id} userId={userId} onChange={() => setRevision(value => value + 1)} />}
    <ConfirmDialog
      open={deleteOpen}
      title="Удалить тренировку?"
      text={`«${workout.title}» и все прикреплённые фото и видео будут удалены без возможности восстановления.`}
      busy={busy}
      onCancel={() => setDeleteOpen(false)}
      onConfirm={() => { setDeleteOpen(false); void remove(); }}
    />
  </article>;
}
