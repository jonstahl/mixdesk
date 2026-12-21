# The plugin's database code against an in-memory library. Run with: prove lms-plugin/t
use strict;
use warnings;
use utf8;
use File::Basename qw(dirname);
use Test::More;

# Plugins::Mixdesk::X lives in ../Mixdesk/X.pm here.
my $dir = dirname(__FILE__) . '/../Mixdesk';
unshift @INC, sub {
	my ($name) = $_[1] =~ m{^Plugins/Mixdesk/(\w+\.pm)$} or return;
	open my $fh, '<', "$dir/$name" or return;
	return $fh;
};

plan skip_all => 'needs DBD::SQLite' unless eval { require DBI; require DBD::SQLite; require YAML::XS; 1 };
require Plugins::Mixdesk::Spouse;
require Plugins::Mixdesk::Christmas;
require Plugins::Mixdesk::Stats;

my $dbh = DBI->connect('dbi:SQLite:dbname=:memory:', '', '', { RaiseError => 1, PrintError => 0 });
$dbh->do($_) for (
	"ATTACH ':memory:' AS persistentdb",
	'CREATE TABLE contributors (id INTEGER PRIMARY KEY, name BLOB)',
	'CREATE TABLE contributor_track (role INT, contributor INT, track INT)',
	'CREATE TABLE genres (id INTEGER PRIMARY KEY, name BLOB)',
	'CREATE TABLE genre_track (genre INT, track INT)',
	'CREATE TABLE tracks (id INTEGER PRIMARY KEY, url TEXT, audio INT, album INT, disc INT, tracknum INT, primary_artist INT)',
	"INSERT INTO genres VALUES (1, 'Christmas')",
);
my $bytes = "Bj\xc3\xb6rk";
$dbh->do('INSERT INTO contributors VALUES (7, ?)', undef, $bytes);
$dbh->do("INSERT INTO contributors VALUES (8, 'Nick Cave')");

# --- spouse mode ---

my $list = Plugins::Mixdesk::Spouse::edit([], add => 'Björk');
$list = Plugins::Mixdesk::Spouse::edit($list, add => 'Nick Cave');
my $reload = YAML::XS::Load(YAML::XS::Dump($list));
for (['now', $list], ['after a restart', $reload]) {
	my ($when, $names) = @$_;
	is_deeply(Plugins::Mixdesk::Spouse::artists($dbh, $names), [{ id => 7, name => 'Björk' }, { id => 8, name => 'Nick Cave' }], "accented names are found $when");
	my %filter = map { lc($_) => 1 } @$names;
	ok($filter{ lc 'BJÖRK' }, "and match what getMix compares them with $when");
}

is_deeply(Plugins::Mixdesk::Spouse::edit([$bytes]), ['Björk'], 'names saved as bytes are put right');
is_deeply(Plugins::Mixdesk::Spouse::edit(YAML::XS::Load(YAML::XS::Dump([$bytes]))), ['Björk'], 'and once they have been through the prefs file');
is_deeply(Plugins::Mixdesk::Spouse::edit(['Sigur Rós', '坂本龍一', 'AC/DC']), ['Sigur Rós', '坂本龍一', 'AC/DC'], 'good names are left alone');
is_deeply(Plugins::Mixdesk::Spouse::edit(['Gone', 'Björk'], remove => 'Björk'), ['Gone'], 'a name the library lacks survives an edit');
is_deeply(Plugins::Mixdesk::Spouse::edit(['Björk'], add => 'Björk'), ['Björk'], 'a name is only listed once');

# --- Christmas albums ---

# Albums 1 and 2 are Christmas music, by artists 7 and 8.
for my $n (1 .. 8) {
	my $album = $n <= 4 ? 1 : 2;
	$dbh->do('INSERT INTO tracks VALUES (?, ?, 1, ?, 1, ?, ?)', undef, $n, "u$n", $album, $n, 6 + $album);
	$dbh->do('INSERT INTO genre_track VALUES (1, ?)', undef, $n);
	$dbh->do('INSERT INTO contributor_track VALUES (1, ?, ?)', undef, 6 + $album, $n);
}
is(Plugins::Mixdesk::Stats::available($dbh), 0, 'no TrackStat is an answer, not an error');
$dbh->do('CREATE TABLE persistentdb.track_history (url TEXT, played INT)');
is(Plugins::Mixdesk::Stats::available($dbh), 0, 'nor is half of it');
$dbh->do('CREATE TABLE persistentdb.track_statistics (url TEXT, playCount INT, lastPlayed INT, rating INT)');
is(Plugins::Mixdesk::Stats::available($dbh), 1, 'TrackStat is found');

my $next = sub { Plugins::Mixdesk::Christmas::album($dbh, since => 0, max => 2, @_) };
is_deeply($next->(skip_tracks => [1]), [5 .. 8], 'the album not in the queue follows');
is_deeply($next->(skip_tracks => [1, 5]), [], 'with both queued there is none');
is_deeply($next->(skip_tracks => [5], leave_out => ['Björk']), [], 'an accented spouse artist is left out');

$dbh->do("INSERT INTO persistentdb.track_history VALUES ('u$_', 5), ('u$_', 6)") for 5 .. 8;
is_deeply($next->(skip_tracks => [1]), [], 'an album that has had its plays rests');

done_testing();
