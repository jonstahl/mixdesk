package Plugins::Mixdesk::Plugin;

# Serves the built Mixdesk web app at http://<server>:9000/mixdesk/.
#
# The app lives in HTML/EN/mixdesk. A raw handler serves it, writing each
# response itself: LMS's static-file code would send .js and .css as
# application/octet-stream (which browsers refuse to run), and its download
# handler marks pages as attachments. Raw handlers run before either.
#
# With the "homepage" setting on, the server's own address (/ and /index.html)
# serves the app too, in place of the default skin's home page. The app finds
# its files at absolute /mixdesk/ paths and routes on the URL hash, so it runs
# the same from either address. The other skins stay at /<skin>/, e.g. /material/.
#
# A raw handler can't pass a request on, so the handler is only registered
# while the setting is on and is removed when it's switched off, which takes
# effect at once with no restart.
#
# Everything else the app needs (jsonrpc.js, cover art, the settings pages) is
# LMS itself, so it's all same-origin.
#
# The one thing LMS can't answer is what TrackStat has recorded over time, so
# five read-only CLI queries (mixdesk stats / statartists / statlapsed /
# statunplayedalbums / statunplayedtracks) read
# its tables through Plugins::Mixdesk::Stats and hand the Stats page small
# summaries instead of the whole history.
#
# Spouse mode keeps a list of artists out of mixes. The app reads and sets it
# with the "mixdesk spouse" query and "mixdesk setspouse" command, so it lives
# on the server and every browser sees the same list. The list is only kept
# here. The filtering happens where every mix is built, including the queue
# refilling itself (Don't Stop The Music): a patch to the MusicIP plugin's
# getMix, applied by the container's custom-init.sh, reads the prefs below
# (spouse, spouse_artists) and leaves those artists out, next to the genre filter.
#
# Fresh only is kept the same way ("mixdesk fresh" / "mixdesk setfresh", prefs
# fresh and fresh_max). The same patch also reads those, and leaves out tracks
# TrackStat has played more than fresh_max times, plus tracks rated 1 star
# (always), using Plugins::Mixdesk::Stats::unwanted.
#
# Christmas mode ("mixdesk christmas") lists the Christmas tracks that haven't
# yet been played twice this season, from TrackStat's history, through
# Plugins::Mixdesk::Christmas. The app offers it only in December and shuffles
# the list into the queue itself.
#
# When the queue runs out on Christmas music (a Christmas album, or the end of
# a Christmas mode shuffle), a random Christmas album follows, with the same
# two-plays-a-season limit. Don't Stop The Music asks plugins flagged
# canConflictWithDSTM in install.xml whether to stand aside (disableDSTM), so
# it doesn't also add a MusicIP mix there. It's only told to while there is an
# album to follow with; otherwise it carries on as usual.

use strict;
use base qw(Slim::Plugin::Base);

use File::Basename qw(dirname);
use File::Spec::Functions qw(catfile);
use HTTP::Status qw(RC_OK RC_NOT_FOUND);

use Scalar::Util qw(blessed);

use Slim::Control::Request;
use Slim::Schema;
use Slim::Utils::Log;
use Slim::Utils::Prefs;

use Plugins::Mixdesk::Christmas;
use Plugins::Mixdesk::Spouse;
use Plugins::Mixdesk::Stats;

my $log = Slim::Utils::Log->addLogCategory({
	category     => 'plugin.mixdesk',
	defaultLevel => 'WARN',
	description  => 'PLUGIN_MIXDESK',
});

my $prefs = preferences('plugin.mixdesk');

my $htdocs = catfile(dirname(__FILE__), 'HTML', 'EN', 'mixdesk');

my %types = (
	html  => 'text/html; charset=utf-8',
	js    => 'application/javascript; charset=utf-8',
	css   => 'text/css; charset=utf-8',
	svg   => 'image/svg+xml',
	png   => 'image/png',
	ico   => 'image/x-icon',
	json  => 'application/json',
	woff2 => 'font/woff2',
	webmanifest => 'application/manifest+json',
);

sub initPlugin {
	my $class = shift;
	$class->SUPER::initPlugin(@_);

	# Queries for the Stats page. Anyone on the JSON-RPC interface can call
	# them, which is also how the app does.
	Slim::Control::Request::addDispatch(['mixdesk', 'stats'], [0, 1, 1, \&_statsQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'statartists', '_index', '_quantity'], [0, 1, 1, \&_artistsQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'statlapsed', '_index', '_quantity'], [0, 1, 1, \&_lapsedQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'statunplayedalbums', '_quantity'], [0, 1, 1, \&_unplayedAlbumsQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'statunplayedtracks', '_quantity'], [0, 1, 1, \&_unplayedTracksQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'statplays'], [0, 1, 1, \&_playsQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'spouse'], [0, 1, 0, \&_spouseQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'setspouse'], [0, 0, 1, \&_setSpouseCommand]);
	Slim::Control::Request::addDispatch(['mixdesk', 'fresh'], [0, 1, 0, \&_freshQuery]);
	Slim::Control::Request::addDispatch(['mixdesk', 'setfresh'], [0, 0, 1, \&_setFreshCommand]);
	Slim::Control::Request::addDispatch(['mixdesk', 'christmas'], [0, 1, 1, \&_christmasQuery]);

	Slim::Control::Request::subscribe(\&_christmasRefill, [['playlist'], ['newsong']]);

	$prefs->init({ homepage => 0, spouse => 0, spouse_artists => [], fresh => 1, fresh_max => 2 });

	# Accented names saved by 1.7.0 and earlier were kept as bytes, which matched nothing in getMix.
	my $saved = $prefs->get('spouse_artists') || [];
	my $names = Plugins::Mixdesk::Spouse::edit($saved);
	$prefs->set('spouse_artists', $names) if join("\n", @$saved) ne join("\n", @$names);

	return unless main::WEBUI;

	Slim::Web::Pages->addRawFunction('^/?mixdesk(?:/|$)', \&_serve);

	require Plugins::Mixdesk::Settings;
	Plugins::Mixdesk::Settings->new;

	$prefs->setChange(\&_homepage, 'homepage');
	_homepage();
}

# --- Spouse mode -----------------------------------------------------------------

sub _spouseQuery {
	my $request = shift;

	if ($request->isNotQuery([['mixdesk'], ['spouse']])) {
		$request->setStatusBadDispatch();
		return;
	}

	my $artists = eval { Plugins::Mixdesk::Spouse::artists(Slim::Schema->dbh, $prefs->get('spouse_artists') || []) } || [];
	$log->warn("spouse: $@") if $@;

	$request->addResult('on', $prefs->get('spouse') ? 1 : 0);
	my $i = 0;
	for my $a (@$artists) {
		$request->addResultLoop('artists_loop', $i, 'id', $a->{id});
		$request->addResultLoop('artists_loop', $i, 'name', $a->{name});
		$i++;
	}
	$request->setStatusDone();
}

# on:0|1, add:<artist name> and remove:<artist name>; each can be left out. The
# list is only ever changed a name at a time: a page that has been open since
# before a rescan has ids that now belong to other artists, and may not know
# about names the library is missing just now.
sub _setSpouseCommand {
	my $request = shift;

	if ($request->isNotCommand([['mixdesk'], ['setspouse']])) {
		$request->setStatusBadDispatch();
		return;
	}

	my $on = $request->getParam('on');
	$prefs->set('spouse', $on ? 1 : 0) if defined $on;

	my ($add, $remove) = ($request->getParam('add'), $request->getParam('remove'));
	if (defined $add || defined $remove) {
		$prefs->set('spouse_artists', Plugins::Mixdesk::Spouse::edit($prefs->get('spouse_artists') || [], add => $add, remove => $remove));
	}

	$request->setStatusDone();
}

# --- Fresh only ------------------------------------------------------------------

sub _freshQuery {
	my $request = shift;

	if ($request->isNotQuery([['mixdesk'], ['fresh']])) {
		$request->setStatusBadDispatch();
		return;
	}

	$request->addResult('on', $prefs->get('fresh') ? 1 : 0);
	$request->addResult('max', _int($prefs->get('fresh_max'), 2));
	$request->setStatusDone();
}

# on:0|1 and max:<plays>; either can be left out to keep it as it is.
sub _setFreshCommand {
	my $request = shift;

	if ($request->isNotCommand([['mixdesk'], ['setfresh']])) {
		$request->setStatusBadDispatch();
		return;
	}

	my $on = $request->getParam('on');
	$prefs->set('fresh', $on ? 1 : 0) if defined $on;

	my $max = _int($request->getParam('max'), undef);
	$prefs->set('fresh_max', $max < 0 ? 0 : $max > 999 ? 999 : $max) if defined $max;

	$request->setStatusDone();
}

# --- Christmas mode --------------------------------------------------------------

# since:<epoch the season started, as the app's clock has it> and max:<plays a
# track gets per season>, 2 if left out. Answers available:0 without
# TrackStat, since there'd be no way to tell what has been played. Otherwise
# count (tracks still to play), spent (tracks played max times already) and
# tracks_loop of id and artist (primary artist id) for those still to play.
sub _christmasQuery {
	my $request = shift;

	if ($request->isNotQuery([['mixdesk'], ['christmas']])) {
		$request->setStatusBadDispatch();
		return;
	}

	my $max = _int($request->getParam('max'), 2);
	my $r = eval {
		my $dbh = Slim::Schema->dbh;
		Plugins::Mixdesk::Stats::available($dbh)
			? Plugins::Mixdesk::Christmas::season(
				$dbh,
				since     => _int($request->getParam('since'), 0),
				max       => $max < 1 ? 1 : $max,
				leave_out => $prefs->get('spouse') ? ($prefs->get('spouse_artists') || []) : [],
			)
			: undef;
	};
	$log->warn("christmas: $@") if $@;

	$request->addResult('available', $r ? 1 : 0);
	if ($r) {
		$request->addResult('count', scalar @{ $r->{tracks} });
		$request->addResult('spent', $r->{spent});
		my $i = 0;
		for my $t (@{ $r->{tracks} }) {
			$request->addResultLoop('tracks_loop', $i, 'id', $t->{id});
			$request->addResultLoop('tracks_loop', $i, 'artist', $t->{artist});
			$i++;
		}
	}
	$request->setStatusDone();
}

# Whether the queue ends on Christmas music, so a Christmas album should follow it.
sub _endsOnChristmas {
	my $client = shift;
	my $count = Slim::Player::Playlist::count($client) or return 0;
	my $last = Slim::Player::Playlist::track($client, $count - 1);
	return 0 unless blessed($last) && $last->can('id') && !($last->can('remote') && $last->remote);
	my $yes = eval { Plugins::Mixdesk::Christmas::is_christmas(Slim::Schema->dbh, $last->id) };
	$log->warn("christmas check: $@") if $@;
	return $yes ? 1 : 0;
}

# The track ids of an album to follow the queue with, when it ends on Christmas
# music and there's one left to play; otherwise an empty list.
sub _nextChristmasAlbum {
	my $client = shift;
	return [] unless _endsOnChristmas($client);

	my @queued = map { $_->id } grep { blessed($_) && $_->can('id') && ($_->id // 0) > 0 } @{ Slim::Player::Playlist::playList($client) };
	my $ids = eval {
		my $dbh = Slim::Schema->dbh;
		Plugins::Mixdesk::Stats::available($dbh)
			? Plugins::Mixdesk::Christmas::album(
				$dbh,
				since       => Plugins::Mixdesk::Christmas::season_start(),
				max         => 2,
				leave_out   => $prefs->get('spouse') ? ($prefs->get('spouse_artists') || []) : [],
				skip_tracks => \@queued,
			)
			: [];
	};
	$log->warn("christmas album: $@") if $@;
	return $ids || [];
}

# Don't Stop The Music calls this (see install.xml) before refilling a queue.
# With no album to add it must be left to do its job, or the music would stop.
sub disableDSTM {
	my ($class, $client) = @_;
	return scalar @{ _nextChristmasAlbum($client->master) } ? 1 : 0;
}

# On each new song: once the last track in the queue is playing and it's
# Christmas music, add a random Christmas album after it.
sub _christmasRefill {
	my $request = shift;
	my $client = $request->client or return;
	$client = $client->master;

	return if Slim::Player::Playlist::repeat($client);
	my $count = Slim::Player::Playlist::count($client);
	my $index = Slim::Player::Source::streamingSongIndex($client) || 0;
	return if $count - $index - 1 > 0;

	my $ids = _nextChristmasAlbum($client);
	return unless @$ids;

	main::INFOLOG && $log->info('Queue ends on Christmas music; adding ' . scalar(@$ids) . ' tracks of another Christmas album');
	$client->execute(['playlistcontrol', 'cmd:add', 'track_id:' . join(',', @$ids)]);
}

# --- Home page -------------------------------------------------------------------

# A qr// rather than a string: Tie::RegexpHash matches a string key against the
# existing keys, but compares a qr// key by identity, which is also how it's removed.
my $homeRe = qr{^/?(?:index\.html)?$};
my $homeOn = 0;

sub _homepage {
	my $want = $prefs->get('homepage') ? 1 : 0;
	return if $want == $homeOn;

	if ($want) {
		Slim::Web::Pages->addRawFunction($homeRe, \&_home);
	}
	else {
		delete $Slim::Web::Pages::rawFunctions{$homeRe};
	}
	$homeOn = $want;
}

sub _home {
	my ($httpClient, $response) = @_;
	_send($httpClient, $response, 'index.html');
}

# --- Stats queries -------------------------------------------------------------

sub _int {
	my ($v, $default) = @_;
	return defined $v && $v =~ /^-?\d+$/ ? int($v) : $default;
}

# Runs a query against TrackStat's tables and returns its result, with
# available:1 already on the request; the caller adds the rest and finishes.
# When the tables aren't there (TrackStat not installed, or never run) the
# answer is available:0 rather than an error.
sub _stats_query {
	my ($request, $command, $code) = @_;

	if ($request->isNotQuery([['mixdesk'], [$command]])) {
		$request->setStatusBadDispatch();
		return;
	}

	my $result = eval {
		my $dbh = Slim::Schema->dbh;
		Plugins::Mixdesk::Stats::history($dbh) ? $code->($dbh) : undef;
	};
	$log->warn("$command: $@") if $@;

	$request->addResult('available', $result ? 1 : 0);
	$request->setStatusDone() unless $result;
	return $result;
}

sub _statsQuery {
	my $request = shift;
	my $s = _stats_query($request, 'stats', sub {
		Plugins::Mixdesk::Stats::summary(
			shift,
			days => _int($request->getParam('days'), 0),
			tz   => _int($request->getParam('tz'), 0),
			now  => time(),
		);
	}) or return;

	$request->addResult($_, $s->{$_} || 0) for qw(plays tracks artists active_days first library rated);

	my $i = 0;
	for my $star (sort { $a <=> $b } keys %{ $s->{stars} }) {
		$request->addResultLoop('stars_loop', $i, 'stars', $star);
		$request->addResultLoop('stars_loop', $i, 'tracks', $s->{stars}{$star});
		$i++;
	}
	$i = 0;
	for my $d (@{ $s->{days} }) {
		$request->addResultLoop('days_loop', $i, 'day', $d->[0]);
		$request->addResultLoop('days_loop', $i, 'plays', $d->[1]);
		$i++;
	}
	$request->setStatusDone();
}

sub _artistsQuery {
	my $request = shift;
	my $start = _int($request->getParam('_index'), 0);
	my $items = _int($request->getParam('_quantity'), 10);
	my $r = _stats_query($request, 'statartists', sub {
		Plugins::Mixdesk::Stats::artists(
			shift,
			days  => _int($request->getParam('days'), 0),
			start => $start,
			items => $items,
			now   => time(),
		);
	}) or return;

	$request->addResult('count', $r->{count});
	my $i = 0;
	for my $a (@{ $r->{artists} }) {
		$request->addResultLoop('artists_loop', $i, $_, $a->{$_}) for keys %$a;
		$i++;
	}
	$request->setStatusDone();
}

sub _unplayedAlbumsQuery {
	my $request = shift;
	my $items = _int($request->getParam('_quantity'), 12);
	my $r = _stats_query($request, 'statunplayedalbums', sub {
		Plugins::Mixdesk::Stats::unplayed_albums(shift, items => $items);
	}) or return;

	$request->addResult('count', $r->{count});
	my $i = 0;
	for my $a (@{ $r->{albums} }) {
		$request->addResultLoop('albums_loop', $i, $_, $a->{$_}) for keys %$a;
		$i++;
	}
	$request->setStatusDone();
}

sub _unplayedTracksQuery {
	my $request = shift;
	my $items = _int($request->getParam('_quantity'), 10);
	my $r = _stats_query($request, 'statunplayedtracks', sub {
		Plugins::Mixdesk::Stats::unplayed_tracks(shift, items => $items);
	}) or return;

	$request->addResult('count', $r->{count});
	my $i = 0;
	for my $t (@{ $r->{tracks} }) {
		$request->addResultLoop('titles_loop', $i, $_, $t->{$_}) for keys %$t;
		$i++;
	}
	$request->setStatusDone();
}

# Play counts for a handful of tracks (track_id:1,2,3), 500 at most. Only
# tracks that have been played come back. disliked_loop lists the ones rated
# 1 star, so the app can leave them out of a mix without asking TrackStat about
# each track; ratings:1 says this plugin answers that (an older one doesn't).
sub _playsQuery {
	my $request = shift;
	my @ids = split /,/, ($request->getParam('track_id') // '');
	splice @ids, 500 if @ids > 500;
	my $r = _stats_query($request, 'statplays', sub {
		my $dbh = shift;
		{
			plays    => Plugins::Mixdesk::Stats::plays($dbh, ids => \@ids),
			disliked => Plugins::Mixdesk::Stats::disliked($dbh, ids => \@ids),
		};
	}) or return;

	$request->addResult('ratings', 1);

	my $i = 0;
	for my $id (sort { $a <=> $b } keys %{ $r->{plays} }) {
		$request->addResultLoop('plays_loop', $i, 'id', $id);
		$request->addResultLoop('plays_loop', $i, 'plays', $r->{plays}{$id});
		$i++;
	}
	$i = 0;
	for my $id (@{ $r->{disliked} }) {
		$request->addResultLoop('disliked_loop', $i++, 'id', $id);
	}
	$request->setStatusDone();
}

sub _lapsedQuery {
	my $request = shift;
	my $start = _int($request->getParam('_index'), 0);
	my $items = _int($request->getParam('_quantity'), 10);
	my $r = _stats_query($request, 'statlapsed', sub {
		Plugins::Mixdesk::Stats::lapsed(
			shift,
			days  => _int($request->getParam('days'), 365),
			start => $start,
			items => $items,
			now   => time(),
		);
	}) or return;

	$request->addResult('count', $r->{count});
	my $i = 0;
	for my $t (@{ $r->{tracks} }) {
		$request->addResultLoop('titles_loop', $i, $_, $t->{$_}) for keys %$t;
		$i++;
	}
	$request->setStatusDone();
}

sub _serve {
	my ($httpClient, $response) = @_;
	_send($httpClient, $response, _relative($response->request->uri->path));
}

sub _send {
	my ($httpClient, $response, $rel) = @_;
	return unless $httpClient->connected;

	my $file = _file($rel);
	my $body = $file && _read($file);

	if (defined $body) {
		my ($ext) = $file =~ /\.(\w+)$/;
		$response->code(RC_OK);
		$response->content_type($types{lc($ext // '')} || 'application/octet-stream');
		# Built assets have content hashes in their names; the page doesn't.
		$response->header('Cache-Control' => $rel =~ m{^assets/} ? 'max-age=31536000, immutable' : 'no-cache');
	}
	else {
		$response->code(RC_NOT_FOUND);
		$response->content_type('text/plain');
		$body = 'Not found';
	}

	# LMS queues the body and writes it out as the socket allows; a raw
	# handler must not close the socket itself or large files get cut off.
	$response->content_length(length $body);
	Slim::Web::HTTP::addHTTPResponse($httpClient, $response, \$body, 1, 0);
}

sub _relative {
	my $path = shift;
	$path =~ s{^/*mixdesk/?}{};
	$path = 'index.html' if $path eq '';
	return $path;
}

sub _file {
	my $rel = shift;

	# Only plain relative paths inside htdocs; anything else is a 404.
	if ($rel =~ m{(?:^|/)\.\.(?:/|$)} || $rel =~ m{^/}) {
		$log->warn("refusing path $rel");
		return;
	}

	my $file = catfile($htdocs, split m{/}, $rel);

	return $file if -f $file;

	# The app routes with #hashes, so an unknown page falls back to the app
	# shell; a missing file with an extension (a stale asset) is a 404.
	return $rel =~ /\.\w+$/ ? undef : catfile($htdocs, 'index.html');
}

sub _read {
	my $file = shift;
	open(my $fh, '<:raw', $file) or do {
		$log->warn("can't read $file: $!");
		return;
	};
	local $/;
	my $body = <$fh>;
	close $fh;
	return $body;
}

1;
