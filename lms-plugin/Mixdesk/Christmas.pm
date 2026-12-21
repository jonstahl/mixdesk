package Plugins::Mixdesk::Christmas;

# Christmas mode: the library's Christmas music, less what has had its plays
# for the season. A track counts as Christmas music when it's in a genre named
# Christmas, Holiday, Holidays or Xmas (any case). Plays come from TrackStat's
# history, so a play counts however it happened, in Christmas mode or not.
#
# Takes a plain DBI handle, like Stats.pm, so it can be tested without LMS.

use strict;
use warnings;

use List::Util qw(shuffle);

use Plugins::Mixdesk::Spouse;

use constant GENRES => qw(christmas holiday holidays xmas);

# TrackStat's rating for 1 star, which mixes always leave out (see Stats::disliked).
use constant DISLIKED => '(s.rating >= 10 AND (s.rating + 10) / 20 = 1)';

# An album is a Christmas album when at least this many of its tracks, and at
# least half of them, are Christmas music. That keeps out a compilation with
# one carol on it.
use constant ALBUM_MIN_TRACKS => 3;

sub _genres { join ',', map { "'$_'" } GENRES }

sub _christmas_ids {
	return 'SELECT gt.track FROM genre_track gt JOIN genres g ON g.id = gt.genre WHERE LOWER(g.name) IN (' . _genres() . ')';
}

=head2 season_start($now)

When this season began, in epoch seconds by the server's clock: 1 December
of this year, or of last year before December comes round.

=cut

sub season_start {
	my $now = shift // time();
	my @t = localtime($now);
	my $year = $t[5] + 1900 - ($t[4] == 11 ? 0 : 1);
	require Time::Local;
	return Time::Local::timelocal(0, 0, 0, 1, 11, $year);
}

# Every Christmas track that isn't rated 1 star or by an artist in
# `leave_out`, with its plays since `since` and where it sits on its album.
sub _tracks {
	my ($dbh, %o) = @_;
	my @names = map { Plugins::Mixdesk::Spouse::bytes($_) } @{ $o{leave_out} || [] };
	my $disliked = DISLIKED;
	my $christmas = _christmas_ids();

	my $spouse = @names
		? 'AND NOT EXISTS (SELECT 1 FROM contributor_track ct JOIN contributors c ON c.id = ct.contributor
		                    WHERE ct.track = t.id AND c.name IN (' . join(',', ('?') x @names) . '))'
		: '';

	return $dbh->selectall_arrayref(
		"SELECT t.id, t.primary_artist AS artist, COALESCE(h.plays, 0) AS plays, t.album, t.disc, t.tracknum
		   FROM tracks t
		   LEFT JOIN (SELECT url, COUNT(*) AS plays FROM persistentdb.track_history
		               WHERE played > 0 AND played >= CAST(? AS INTEGER) GROUP BY url) h ON h.url = t.url
		  WHERE t.audio = 1
		    AND t.id IN ($christmas)
		    AND t.url NOT IN (SELECT s.url FROM persistentdb.track_statistics s WHERE s.url IS NOT NULL AND $disliked)
		    $spouse
		  ORDER BY t.id",
		{ Slice => {} }, $o{since} || 0, @names
	);
}

=head2 season($dbh, since => EPOCH, max => N, leave_out => [ARTIST NAME, ...])

Every Christmas track, with the times it has been played since `since` (the
start of the season). Returns { tracks => [{ id, artist, plays }], spent => N },
where `tracks` holds only those played fewer than `max` times and `spent`
counts the rest. Tracks rated 1 star, and tracks by the artists in
`leave_out` (spouse mode), aren't counted either way. `artist` is the primary
artist's id, so the caller can keep one artist's tracks apart.

Dies when TrackStat's tables are missing; the caller wraps it in an eval.

=cut

sub season {
	my ($dbh, %o) = @_;
	my $max = $o{max} // 2;

	my (@tracks, $spent);
	for my $t (@{ _tracks($dbh, %o) }) {
		if ($t->{plays} >= $max) {
			$spent++;
			next;
		}
		push @tracks, { id => $t->{id}, artist => $t->{artist} // 0, plays => $t->{plays} };
	}

	return { tracks => \@tracks, spent => $spent || 0 };
}

=head2 is_christmas($dbh, $track_id)

Whether a track is Christmas music.

=cut

sub is_christmas {
	my ($dbh, $id) = @_;
	return 0 unless defined $id && $id =~ /^\d+$/;
	my ($yes) = $dbh->selectrow_array(_christmas_ids() . ' AND gt.track = ? LIMIT 1', undef, $id);
	return $yes ? 1 : 0;
}

=head2 album($dbh, since => EPOCH, max => N, leave_out => [...], skip_tracks => [TRACK ID, ...])

A random Christmas album to follow on from the queue, as its track ids in
album order, or an empty list when there's none. Albums with a track in
`skip_tracks` (the queue) are passed over, and so are the album's tracks
that have had `max` plays this season, are rated 1 star, or are by an artist
in `leave_out`, as in `season`. An album only counts when at least
ALBUM_MIN_TRACKS of its tracks, and half of them, are Christmas music and
still to play.

=cut

sub album {
	my ($dbh, %o) = @_;
	my $max = $o{max} // 2;

	my %skip;
	my @queued = grep { /^\d+$/ } @{ $o{skip_tracks} || [] };
	if (@queued) {
		my $in = join ',', map { int } @queued;
		$skip{ $_->[0] } = 1 for @{ $dbh->selectall_arrayref("SELECT DISTINCT album FROM tracks WHERE id IN ($in) AND album IS NOT NULL") };
	}

	# Only albums with Christmas music on them: this runs on song changes, so it shouldn't count the whole library.
	my $christmas = _christmas_ids();
	my %size = map { $_->[0] => $_->[1] } @{ $dbh->selectall_arrayref("SELECT album, COUNT(*) FROM tracks WHERE audio = 1 AND album IN (SELECT album FROM tracks WHERE id IN ($christmas)) GROUP BY album") };

	my %left;
	for my $t (@{ _tracks($dbh, %o) }) {
		next if !defined $t->{album} || $skip{ $t->{album} } || $t->{plays} >= $max;
		push @{ $left{ $t->{album} } }, $t;
	}

	my @albums = grep {
		my $n = scalar @{ $left{$_} };
		$n >= ALBUM_MIN_TRACKS && $n * 2 >= ($size{$_} || 0);
	} keys %left;
	return [] unless @albums;

	my ($pick) = shuffle @albums;
	return [ map { $_->{id} } sort { ($a->{disc} || 0) <=> ($b->{disc} || 0) || ($a->{tracknum} || 0) <=> ($b->{tracknum} || 0) || $a->{id} <=> $b->{id} } @{ $left{$pick} } ];
}

1;
