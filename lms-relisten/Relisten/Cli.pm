package Plugins::Relisten::Cli;

# Queries and commands for other clients (Mixdesk) to browse Relisten and
# queue it. They answer in JSON-RPC results, not menus, and use the same
# lookups as the menu in Plugin.pm, so the format order, the sample rate
# limit and the favorites apply here too.
#
#   relisten favorites                         favorites_loop: slug name
#   relisten setfavorite slug:X name:Y on:0|1
#   relisten artists                           artists_loop: slug name shows recordings featured favorite
#   relisten years artist:X                    years_loop: year shows rating
#   relisten shows artist:X year:YYYY          shows_loop: date venue location sbd sources rating
#   relisten shows artist:X list:top|today     (the same, for the top rated shows or this day in history)
#   relisten shows list:today                  this day in history across artists; adds artist and name
#   relisten sources artist:X date:D           sources_loop, best first: id kind rating reviews duration format notes
#   relisten tracks artist:X date:D [source:ID]  tracks_loop: title duration set; format is what will play
#   relisten enqueue artist:X date:D [source:ID] cmd:load|insert|add     (needs a player)
#
# Anything that goes to the Relisten API answers a moment later, so those are
# left processing until the reply arrives. If Relisten can't be reached the
# result has an "error" field.

use strict;

use Slim::Control::Request;
use Slim::Schema;
use Slim::Utils::Log;

my $log = logger('plugin.relisten');

sub init {
	Slim::Control::Request::addDispatch(['relisten', 'favorites'],   [0, 1, 0, \&_favorites]);
	Slim::Control::Request::addDispatch(['relisten', 'setfavorite'], [0, 0, 1, \&_setFavorite]);
	Slim::Control::Request::addDispatch(['relisten', 'artists'],     [0, 1, 1, \&_artists]);
	Slim::Control::Request::addDispatch(['relisten', 'years'],       [0, 1, 1, \&_years]);
	Slim::Control::Request::addDispatch(['relisten', 'shows'],       [0, 1, 1, \&_shows]);
	Slim::Control::Request::addDispatch(['relisten', 'sources'],     [0, 1, 1, \&_sources]);
	Slim::Control::Request::addDispatch(['relisten', 'tracks'],      [0, 1, 1, \&_tracks]);
	Slim::Control::Request::addDispatch(['relisten', 'enqueue'],     [1, 0, 1, \&_enqueue]);
}

# --- plumbing --------------------------------------------------------------------

# Params end up in API paths, so only plain ones get through.
my %SHAPE = (
	artist => qr/^[A-Za-z0-9_-]+$/,
	date   => qr/^\d{4}-\d{2}-\d{2}$/,
	year   => qr/^\d{4}$/,
	source => qr/^[A-Za-z0-9_-]+$/,
	list   => qr/^(?:top|today)$/,
);

sub _param {
	my ($request, $name) = @_;

	# Always one value, so a missing param can't shift the others up in a list.
	my $v = $request->getParam($name);
	return undef unless defined $v && length $v;
	return $v =~ $SHAPE{$name} ? $v : undef;
}

# The answer to a query that went to the API: "error" if there wasn't one.
sub _unreachable {
	my $request = shift;

	$request->addResult('error', 'Relisten did not answer');
	$request->setStatusDone();
}

sub _round { defined $_[0] && $_[0] ? sprintf('%.1f', $_[0]) + 0 : 0 }

sub _bad {
	my ($request, $why) = @_;

	$log->warn("relisten: $why");
	$request->setStatusBadParams();
}

# The show for artist and date, and the source asked for (or the best one).
sub _withShow {
	my ($request, $cb) = @_;

	my ($artist, $date) = (_param($request, 'artist'), _param($request, 'date'));
	return _bad($request, 'artist and date are needed') unless $artist && $date;

	my $want = _param($request, 'source');

	$request->setStatusProcessing();

	Plugins::Relisten::Plugin::api("/artists/$artist/shows/$date", sub {
		my $show = shift or return _unreachable($request);

		my @sources = Plugins::Relisten::Plugin::bestFirst(@{ $show->{sources} || [] });
		my ($src) = $want ? grep { $_->{uuid} eq $want } @sources : $sources[0];

		return _unreachable($request) unless $src;

		$cb->($show, $src, \@sources);
	});
}

# --- favorites ---------------------------------------------------------------------

sub _favorites {
	my $request = shift;

	my $i = 0;
	for my $f (Plugins::Relisten::Plugin::favorites()) {
		$request->addResultLoop('favorites_loop', $i, 'slug', $f->{slug});
		$request->addResultLoop('favorites_loop', $i, 'name', $f->{name});
		$i++;
	}
	$request->addResult('count', $i);
	$request->setStatusDone();
}

sub _setFavorite {
	my $request = shift;

	my $slug = $request->getParam('slug');
	my $name = $request->getParam('name');

	return _bad($request, 'slug and name are needed')
		unless defined $slug && $slug =~ $SHAPE{artist} && defined $name && length $name && length $name < 200;

	Plugins::Relisten::Plugin::setFavorite($slug, $name, $request->getParam('on') ? 1 : 0);
	$request->setStatusDone();
}

# --- browsing ----------------------------------------------------------------------

sub _artists {
	my $request = shift;

	$request->setStatusProcessing();

	Plugins::Relisten::Plugin::artists(sub {
		my $all = shift or return _unreachable($request);

		my %fav = map { $_->{slug} => 1 } Plugins::Relisten::Plugin::favorites();

		my $i = 0;
		for my $a (@$all) {
			$request->addResultLoop('artists_loop', $i, 'slug', $a->{slug});
			$request->addResultLoop('artists_loop', $i, 'name', $a->{name});
			$request->addResultLoop('artists_loop', $i, 'shows', $a->{show_count} || 0);
			$request->addResultLoop('artists_loop', $i, 'recordings', $a->{source_count} || 0);
			$request->addResultLoop('artists_loop', $i, 'featured', $a->{featured} ? 1 : 0);
			$request->addResultLoop('artists_loop', $i, 'favorite', $fav{ $a->{slug} } ? 1 : 0);
			$i++;
		}
		$request->addResult('count', $i);
		$request->setStatusDone();
	});
}

sub _years {
	my $request = shift;

	my $artist = _param($request, 'artist') or return _bad($request, 'artist is needed');

	$request->setStatusProcessing();

	Plugins::Relisten::Plugin::api("/artists/$artist/years", sub {
		my $years = shift or return _unreachable($request);

		my $i = 0;
		for my $y (sort { $a->{year} cmp $b->{year} } @$years) {
			$request->addResultLoop('years_loop', $i, 'year', $y->{year});
			$request->addResultLoop('years_loop', $i, 'shows', $y->{show_count} || 0);
			$request->addResultLoop('years_loop', $i, 'rating', _round($y->{avg_rating}));
			$i++;
		}
		$request->addResult('count', $i);
		$request->setStatusDone();
	});
}

sub _shows {
	my $request = shift;

	my ($artist, $year, $list) = map { _param($request, $_) } qw(artist year list);

	my $path = $artist && $year ? "/artists/$artist/years/$year"
	         : $artist && $list ? "/artists/$artist/shows/$list"
	         : $list && $list eq 'today' ? '/shows/today'
	         : undef;

	return _bad($request, 'artist with year or list, or list:today') unless $path;

	$request->setStatusProcessing();

	Plugins::Relisten::Plugin::api($path, sub {
		my $data = shift or return _unreachable($request);

		my $shows = ref $data eq 'HASH' ? $data->{shows} : $data;
		my @shows = $list && $list eq 'top' ? @{ $shows || [] } : sort { $a->{display_date} cmp $b->{display_date} } @{ $shows || [] };

		my $i = 0;
		for my $s (@shows) {
			my $venue = $s->{venue} || {};

			$request->addResultLoop('shows_loop', $i, 'date', $s->{display_date});
			$request->addResultLoop('shows_loop', $i, 'venue', $venue->{name} // '');
			$request->addResultLoop('shows_loop', $i, 'location', $venue->{location} // '');
			$request->addResultLoop('shows_loop', $i, 'sbd', $s->{has_soundboard_source} ? 1 : 0);
			$request->addResultLoop('shows_loop', $i, 'sources', $s->{source_count} || 0);
			$request->addResultLoop('shows_loop', $i, 'rating', _round($s->{avg_rating}));

			if (my $a = $s->{artist}) {
				$request->addResultLoop('shows_loop', $i, 'artist', $a->{slug});
				$request->addResultLoop('shows_loop', $i, 'name', $a->{name});
			}
			$i++;
		}
		$request->addResult('count', $i);
		$request->setStatusDone();
	});
}

# --- one show ----------------------------------------------------------------------

sub _sources {
	my $request = shift;

	_withShow($request, sub {
		my ($show, $src, $sources) = @_;

		my $venue = $show->{venue} || {};
		$request->addResult('venue', $venue->{name} // '');
		$request->addResult('location', $venue->{location} // '');

		my $i = 0;
		for my $s (@$sources) {
			$request->addResultLoop('sources_loop', $i, 'id', $s->{uuid});
			$request->addResultLoop('sources_loop', $i, 'kind', $s->{is_soundboard} ? 'SBD' : 'AUD');
			$request->addResultLoop('sources_loop', $i, 'rating', _round($s->{avg_rating}));
			$request->addResultLoop('sources_loop', $i, 'reviews', $s->{review_count} || 0);
			$request->addResultLoop('sources_loop', $i, 'duration', int($s->{duration} || 0));
			$request->addResultLoop('sources_loop', $i, 'format', Plugins::Relisten::Plugin::playFormat($s));
			$request->addResultLoop('sources_loop', $i, 'notes', Plugins::Relisten::Plugin::brief($s->{source} || $s->{upstream_identifier}));
			$i++;
		}
		$request->addResult('count', $i);
		$request->setStatusDone();
	});
}

sub _tracks {
	my $request = shift;

	_withShow($request, sub {
		my ($show, $src) = @_;

		Plugins::Relisten::Plugin::resolvedTracks($src, sub {
			my ($list, $format) = @_;

			$request->addResult('source', $src->{uuid});
			$request->addResult('format', $format);
			# A 24-bit source that went to MP3 under the sample rate limit.
			$request->addResult('limited', Plugins::Relisten::Plugin::playFormat($src) ne 'mp3' && $format eq 'mp3' ? 1 : 0);

			my $i = 0;
			for my $t (@$list) {
				$request->addResultLoop('tracks_loop', $i, 'title', $t->{title});
				$request->addResultLoop('tracks_loop', $i, 'duration', int($t->{duration} || 0));
				$request->addResultLoop('tracks_loop', $i, 'set', $t->{set} // '');
				$i++;
			}
			$request->addResult('count', $i);
			$request->setStatusDone();
		});
	});
}

# --- queueing ----------------------------------------------------------------------

# Remote tracks have nothing in the library to say what they are, so tell LMS
# before they're queued. If that fails the track still queues, by its URL.
sub _describe {
	my ($url, $t, $artist, $album) = @_;

	eval {
		Slim::Schema->updateOrCreate({
			url        => $url,
			attributes => {
				TITLE    => $t->{title},
				ARTIST   => $artist,
				ALBUM    => $album,
				TRACKNUM => $t->{position},
				SECS     => $t->{duration},
			},
		});
	};
	$log->warn("Could not describe $url: $@") if $@;
}

sub _enqueue {
	my $request = shift;

	my $client = $request->client or return _bad($request, 'a player is needed');
	my $cmd    = $request->getParam('cmd') // 'add';

	return _bad($request, "unknown cmd $cmd") unless $cmd =~ /^(?:load|insert|add)$/;

	_withShow($request, sub {
		my ($show, $src) = @_;

		Plugins::Relisten::Plugin::resolvedTracks($src, sub {
			my ($list, $format) = @_;

			return _unreachable($request) unless @$list;

			my $artist = $request->getParam('name') // '';
			my $venue  = ($show->{venue} || {})->{name};
			my $album  = join(' - ', grep { defined && length } $show->{display_date}, $venue);

			_describe($_->{url}, $_, $artist, $album) for @$list;

			my @urls = map { $_->{url} } @$list;

			if ($cmd eq 'load') {
				my $first = shift @urls;
				Slim::Control::Request::executeRequest($client, ['playlist', 'play', $first]);
				Slim::Control::Request::executeRequest($client, ['playlist', 'add', $_]) for @urls;
			}
			elsif ($cmd eq 'insert') {
				# Each insert goes right after the playing track, so go backwards to keep the order.
				Slim::Control::Request::executeRequest($client, ['playlist', 'insert', $_]) for reverse @urls;
			}
			else {
				Slim::Control::Request::executeRequest($client, ['playlist', 'add', $_]) for @urls;
			}

			$request->addResult('added', scalar @$list);
			$request->addResult('format', $format);
			$request->setStatusDone();
		});
	});
}

1;
