package Plugins::Relisten::Settings;

# The plugin's page under Settings -> Manage Plugins -> Relisten. Two options:
# the audio format to stream and the highest sample rate to send a player;
# Plugin.pm reads them each time a track list is built.

use strict;
use base qw(Slim::Web::Settings);

use Slim::Utils::Prefs;

my $prefs = preferences('plugin.relisten');

sub name {
	return Slim::Web::HTTP::CSRF->protectName('PLUGIN_RELISTEN');
}

sub page {
	return Slim::Web::HTTP::CSRF->protectURI('plugins/Relisten/settings/basic.html');
}

sub prefs {
	return ($prefs, 'format', 'max_rate');
}

1;
