import { useCallback, useEffect, useState } from 'react';
import { getErrorMessage } from '@/lib/utils';
import { supabase } from '@/lib/supabase-queries';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { PartyPopper, Plus } from 'lucide-react';
import { SpecialEvent, TipEmployee, Colors } from './types';
import { SpecialEventCard } from './SpecialEventCard';

interface SpecialEventsProps {
  colors: Colors;
  tenantId: string;
  companyName: string;
  allEmployees: TipEmployee[];
  canDelete?: boolean;
}

export function SpecialEvents({ colors, tenantId, companyName, allEmployees, canDelete = true }: SpecialEventsProps) {
  const { toast } = useToast();
  const [events, setEvents] = useState<SpecialEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [eventDate, setEventDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');

  const loadEvents = useCallback(async () => {
    if (!tenantId) return;
    try {
      const { data, error } = await supabase
        .from('special_events')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('event_date', { ascending: false });
      if (error) throw error;
      setEvents(data || []);
    } catch (error: unknown) {
      toast({ title: 'Error loading special events', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }, [tenantId, toast]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  const createEvent = async () => {
    if (!name.trim() || !eventDate) {
      toast({ title: 'Please enter a name and date', variant: 'destructive' });
      return;
    }
    setCreating(true);
    try {
      const { error } = await supabase.from('special_events').insert({
        tenant_id: tenantId,
        name: name.trim(),
        event_date: eventDate,
        start_time: startTime || null,
        end_time: endTime || null,
      });
      if (error) throw error;
      toast({ title: `${name.trim()} created` });
      setName('');
      setStartTime('');
      setEndTime('');
      setCreateOpen(false);
      loadEvents();
    } catch (error: unknown) {
      toast({ title: 'Error creating event', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  };

  const deleteEvent = async (event: SpecialEvent) => {
    if (!canDelete) return;
    if (!window.confirm(`Delete "${event.name}"? This removes its logged hours too.`)) return;
    try {
      const { error } = await supabase.from('special_events').delete().eq('id', event.id).eq('tenant_id', tenantId);
      if (error) throw error;
      loadEvents();
    } catch (error: unknown) {
      toast({ title: 'Error deleting event', description: getErrorMessage(error), variant: 'destructive' });
    }
  };

  return (
    <section>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2" style={{ color: colors.brown }}>
          <PartyPopper className="w-5 h-5" />
          <h3 className="font-semibold text-lg">Special Events</h3>
        </div>
        <Dialog open={createOpen} onOpenChange={setCreateOpen}>
          <DialogTrigger asChild>
            <Button size="sm" variant="outline" style={{ borderColor: colors.gold, color: colors.brown }}>
              <Plus className="w-4 h-4 mr-1.5" />
              New Event
            </Button>
          </DialogTrigger>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle style={{ color: colors.brown }}>New Special Event</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label>Event name</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Holiday Market"
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                />
              </div>
              <div>
                <Label>Date</Label>
                <Input
                  type="date"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                />
              </div>
              <div className="flex gap-3">
                <div className="flex-1">
                  <Label>Start time (optional)</Label>
                  <Input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  />
                </div>
                <div className="flex-1">
                  <Label>End time (optional)</Label>
                  <Input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    style={{ backgroundColor: colors.inputBg, borderColor: colors.gold }}
                  />
                </div>
              </div>
              <Button
                onClick={createEvent}
                disabled={creating}
                className="w-full"
                style={{ backgroundColor: colors.gold, color: colors.white }}
              >
                {creating ? 'Creating...' : 'Create Event'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {!loading && events.length === 0 && (
        <p className="text-sm py-2" style={{ color: colors.brownLight }}>
          No special events yet. Tips from these are split only among the people who worked them.
        </p>
      )}

      <div className="space-y-2">
        {events.map((event) => (
          <SpecialEventCard
            key={event.id}
            colors={colors}
            tenantId={tenantId}
            companyName={companyName}
            event={event}
            allEmployees={allEmployees}
            onChanged={loadEvents}
            onDelete={() => deleteEvent(event)}
            canDelete={canDelete}
          />
        ))}
      </div>
    </section>
  );
}
